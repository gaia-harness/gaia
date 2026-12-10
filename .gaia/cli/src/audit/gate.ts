/**
 * The audit's quality gate tiers: the fix tier after every fix (the prose
 * tier instead in a prose-only run) and the final tier once before
 * worthiness, plus the advisory oracles. The steps and the
 * skip logic follow `wiki/decisions/Quality Gate.md`; this module owns which
 * steps each audit tier runs.
 */
import path from 'node:path';
import type {ProcessResult, RunOptions} from '../util/run-process.js';
import type {FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';
import {git, lines} from './step-helpers.js';

export type GateResult = {
  failedStep?: string;
  isPassing: boolean;
  logFile: string;
};

export type GateTier = 'final' | 'fix' | 'prose';

type GateStep = {
  args: readonly string[];
  command: string;
  /** Added to the driver's environment for this step. */
  env?: Readonly<Record<string, string>>;
  name: string;
  timeoutSeconds: number;
};

/**
 * The Quality Gate's Quick check: a changed path matching it is something
 * typecheck, lint, tests or the build can inspect. The page's Quick check
 * runs it through `gaia audit gate-paths`.
 */
export const GATE_PATH_PATTERN =
  /\.(ts|tsx|js|jsx|mjs|cjs|css)$|^([^/]+\/)*(package\.json|pnpm-lock\.yaml|tsconfig.*\.json|vite\.config\.|vitest\.config\.|playwright\.config\.|eslint\.config\.)|^(\.gaia\/packages\.json|([^/]+\/)*gaia\.package\.json)$/;

/** The paths GATE_PATH_PATTERN matches. */
export const selectGatePaths = (paths: readonly string[]): string[] =>
  paths.filter((file) => GATE_PATH_PATTERN.test(file));

/**
 * The page's maintainer frontend filter: a path under these folders is not
 * the web app, so it never selects the final tier's web steps.
 */
const MAINTAINER_NON_FRONTEND_PATTERN = /^\.gaia\/(?:cli|tests|scripts)\//;

// Each step's bound is generous against its slowest healthy run seen on this
// repo (the unit suite runs many minutes); a step past
// it is wedged, and the gate reads it as a failure rather than waiting on.
export const valueSetsStep: GateStep = {
  args: ['value-sets'],
  command: '.gaia/cli/gaia',
  name: 'value-sets',
  timeoutSeconds: 300,
};

export const fixTierSteps: readonly GateStep[] = [
  {
    args: ['typecheck'],
    command: 'pnpm',
    name: 'typecheck',
    timeoutSeconds: 900,
  },
  {args: ['lint'], command: 'pnpm', name: 'lint', timeoutSeconds: 900},
  {args: ['test:ci'], command: 'pnpm', name: 'unit', timeoutSeconds: 1800},
];

export const maintainerFixTierSteps: readonly GateStep[] = [
  {
    args: ['.gaia/tests/verify-harness.sh', 'round'],
    command: 'bash',
    name: 'verify-harness',
    // Shell-lint over the round's delta (whole tree when the delta touches a
    // shell-lint input), line-limit, the distribution checks, and a merge-base
    // re-run of each that fails.
    timeoutSeconds: 1800,
  },
];

/**
 * A prose-only run's gate: what a wording change can break, the lint
 * (Markdown included) and the fitness lint's line limits and dead paths.
 */
const proseTierSteps = (base: string): readonly GateStep[] => [
  {args: ['lint'], command: 'pnpm', name: 'lint', timeoutSeconds: 900},
  {
    args: [
      'fitness',
      'check',
      '--scope',
      'all',
      '--fail-on',
      'error',
      '--base',
      base,
    ],
    command: '.gaia/cli/gaia',
    name: 'fitness',
    timeoutSeconds: 300,
  },
];

export const finalTierSteps: readonly GateStep[] = [
  {args: ['pw'], command: 'pnpm', name: 'e2e', timeoutSeconds: 1800},
  {
    args: ['.gaia/scripts/dev-smoke.sh'],
    command: 'bash',
    name: 'dev-smoke',
    timeoutSeconds: 600,
  },
  {args: ['build'], command: 'pnpm', name: 'build', timeoutSeconds: 900},
];

const ORACLES_TIMEOUT_SECONDS = 1200;
const LOG_TAIL_CHARACTERS = 20_000;

// `effects.run` has no deadline of its own, and a spawnSync timeout signals
// only the direct child, leaving a grandchild (a test worker, a dev server)
// holding the output pipe so the call never returns. This wrapper starts the
// command as its own process group (`set -m`), signals that group alone at
// the deadline, and reports a deadline as exit 124. `$SECONDS` counts whole
// wall-clock seconds and can reach the bound for a command that finished just
// inside it, so the watcher reports that it fired through its own exit status
// (9, from a TERM trap set only once it has fired, so an earlier TERM kills it
// outright), never a temp file that needs a writable TMPDIR.
// It reports a timeout only when the command itself was still running at the
// deadline: its process group also holds for a leftover grandchild, and
// `kill -0` also succeeds on an exited command not yet reaped, which `ps`
// shows as `Z`. Once the command exits, its group is stopped (TERM, then KILL
// past a five-second grace): a grandchild left in it would hold the output
// pipe, and the synchronous caller would wait on it past the bound.
const BOUNDED_RUN_SCRIPT = [
  'set -m',
  // eslint-disable-next-line no-template-curly-in-string -- bash parameter expansion, not a template
  '"${@:2}" &',
  'child=$!',
  '(',
  '  fired=0',
  '  sleep "$1"',
  `  case $(ps -o state= -p "$child") in Z*) ;; *) kill -0 "$child" && { trap 'exit 9' TERM; fired=9; } ;; esac`,
  '  kill -TERM -- "-$child"',
  // `wait` returns on a trapped signal at once; a foreground sleep forked as
  // the signal lands would hold the trap until it ends.
  '  sleep 5 & wait "$!"',
  '  kill -KILL -- "-$child"',
  '  exit "$fired"',
  ') >/dev/null 2>&1 &',
  'watcher=$!',
  'wait "$child"',
  'status=$?',
  'kill -- "-$watcher" 2>/dev/null',
  'wait "$watcher" 2>/dev/null',
  'watched=$?',
  'if kill -TERM -- "-$child" 2>/dev/null; then',
  '  for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 -- "-$child" 2>/dev/null || break; sleep 0.5; done',
  '  kill -KILL -- "-$child" 2>/dev/null',
  'fi',
  // A caller that reports only stderr would otherwise print no cause at all.
  String.raw`[ "$watched" -ne 9 ] || { printf "timed out after %ss\n" "$1" >&2; exit 124; }`,
  'exit "$status"',
].join('\n');

/** A bounded command with the environment or stdin it runs with. */
type BoundedCommand = Pick<RunOptions, 'env' | 'input'> & {
  argv: readonly string[];
};

const asBounded = (
  command: BoundedCommand | readonly string[]
): BoundedCommand =>
  Array.isArray(command) ? {argv: command} : (command as BoundedCommand);

/**
 * Runs a command in the audited root under a deadline (exit 124 past it, with
 * `timed out after <n>s` on stderr). Its environment and stdin come only from
 * the command, never from the context.
 */
export const runBounded = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  timeoutSeconds: number,
  command: BoundedCommand | readonly string[]
): ProcessResult => {
  const {argv, env, input} = asBounded(command);

  return context.effects.run(
    'bash',
    ['-c', BOUNDED_RUN_SCRIPT, 'bounded-run', String(timeoutSeconds), ...argv],
    {cwd: context.root, env, input}
  );
};

/**
 * `runBounded` for a long step: the command leads its own process group, held
 * in the driver's child registry while it runs, so an interrupt can kill it.
 */
export const runBoundedAsync = async (
  context: Pick<FlowContext, 'effects' | 'root'>,
  timeoutSeconds: number,
  command: BoundedCommand | readonly string[]
): Promise<ProcessResult> => {
  const {argv, env, input} = asBounded(command);
  const [program = '', ...args] = argv;

  return context.effects.runAsync(program, args, {
    cwd: context.root,
    env,
    input,
    timeoutSeconds,
  });
};

/**
 * The paths the tier judges: for the fix tier, the uncommitted delta
 * (tracked changes and new files); for the final tier, the whole audited
 * change. Undefined when git cannot say, which runs every step.
 */
const changedPaths = (
  context: FlowContext,
  tier: GateTier
): string[] | undefined => {
  if (tier === 'final') {
    const diff = git(
      context,
      'diff',
      '--name-only',
      '--no-renames',
      `${context.base}...HEAD`
    );

    return diff.exitCode === 0 ? lines(diff.stdout) : undefined;
  }

  const tracked = git(context, 'diff', '--name-only', '--no-renames', 'HEAD');
  const untracked = git(context, 'ls-files', '--others', '--exclude-standard');

  if (tracked.exitCode !== 0 || untracked.exitCode !== 0) return undefined;

  return [...lines(tracked.stdout), ...lines(untracked.stdout)];
};

const isGateAffecting = (
  context: FlowContext,
  tier: GateTier,
  paths: readonly string[] | undefined
): boolean => {
  if (paths === undefined) return true;

  const affecting = selectGatePaths(paths);

  if (tier === 'final' && context.isMaintainerRepo) {
    return affecting.some(
      (file) => !MAINTAINER_NON_FRONTEND_PATTERN.test(file)
    );
  }

  return affecting.length > 0;
};

/** The steps a tier runs for what changed, in order. */
const tierSteps = (
  context: FlowContext,
  tier: GateTier,
  paths: readonly string[] | undefined
): readonly GateStep[] => {
  if (tier === 'prose') return proseTierSteps(context.base);

  const isAffecting = isGateAffecting(context, tier, paths);

  if (tier === 'final') return isAffecting ? finalTierSteps : [];

  // The round measures line growth from the PR's own base, which a PR into a
  // branch other than main needs: its merge base with main would count the
  // parent branch's growth.
  const harnessSteps = maintainerFixTierSteps.map((step) => ({
    ...step,
    env: {GAIA_VERIFY_LINE_LIMIT_BASE: context.base},
  }));

  // The harness round covers shell and hook files no frontend pattern
  // selects, so it runs on any non-empty maintainer delta.
  if (!isAffecting) {
    const hasDelta = paths === undefined || paths.length > 0;

    return [
      valueSetsStep,
      ...(context.isMaintainerRepo && hasDelta ? harnessSteps : []),
    ];
  }

  // The harness round runs ahead of typecheck, lint and unit: it is cheaper;
  // its header in .gaia/tests/verify-harness.sh lists what it runs.
  return [
    valueSetsStep,
    ...(context.isMaintainerRepo ? harnessSteps : []),
    ...fixTierSteps,
  ];
};

const runSteps = async (
  context: FlowContext,
  {
    label,
    logFile,
    steps,
    tier,
  }: {
    label: string;
    logFile: string;
    steps: readonly GateStep[];
    tier: GateTier;
  }
): Promise<GateResult> => {
  for (const step of steps) {
    context.effects.appendFile(
      logFile,
      `===== ${step.name}: ${[step.command, ...step.args].join(' ')}\n`
    );

    // eslint-disable-next-line no-await-in-loop -- the tier stops at its first failing step
    const result = await runBoundedAsync(context, step.timeoutSeconds, {
      argv: [step.command, ...step.args],
      env: step.env && {...process.env, ...step.env},
    });

    context.effects.appendFile(
      logFile,
      `${result.stdout.slice(-LOG_TAIL_CHARACTERS)}\n${result.stderr.slice(-LOG_TAIL_CHARACTERS)}\n===== ${step.name} exit ${result.exitCode}\n`
    );

    if (result.exitCode !== 0) {
      logEvent(context, {failed: step.name, kind: 'gate', label, tier});

      return {failedStep: step.name, isPassing: false, logFile};
    }
  }

  logEvent(context, {
    kind: 'gate',
    label,
    passed: steps.map((step) => step.name).join(','),
    tier,
  });

  return {isPassing: true, logFile};
};

/**
 * Runs one tier in the audited root, stopping at the first failing step.
 * Each step's output is appended to `<auditFolder>/gate-<label>.log` under a
 * header line naming the step.
 */
export const runGate = async (
  context: FlowContext,
  tier: GateTier,
  label: string
): Promise<GateResult> => {
  const logFile = path.join(context.auditFolder, `gate-${label}.log`);
  const steps = tierSteps(context, tier, changedPaths(context, tier));

  context.stage?.('Checks');

  return timeStage(context, 'Checks', async () =>
    runSteps(context, {label, logFile, steps, tier})
  );
};

/**
 * Runs react-doctor, knip and the advisories over the audited change. The
 * table is advisory only: it is shown in the comment and never gates.
 */
export const runOracles = async (context: FlowContext): Promise<string> => {
  const script = path.join(
    context.machineryRoot,
    '.gaia/scripts/audit-frontend-oracles.sh'
  );
  const result = await timeStage(context, 'Oracles', async () =>
    runBoundedAsync(context, ORACLES_TIMEOUT_SECONDS, [
      'bash',
      script,
      '--root',
      context.root,
      '--base',
      context.base,
      '--out',
      path.join(context.auditFolder, 'oracles'),
    ])
  );
  // A timeout or failure must not read as a clean run: the comment folds an
  // empty table into "nothing to report".
  const failure =
    result.exitCode === 0 ?
      []
    : [
        `The oracle script did not finish (exit ${result.exitCode}); an oracle it did not reach did not run.`,
      ];
  const table = [result.stdout.trim(), ...failure]
    .filter((part) => part !== '')
    .join('\n\n');

  context.state.oracles = table;
  logEvent(context, {exitCode: result.exitCode, kind: 'oracles'});

  return table;
};
