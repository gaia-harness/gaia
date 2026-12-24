/**
 * The audit's quality gate tiers: the fix tier after every fix and the final
 * tier once before worthiness, plus the advisory oracles. The steps and the
 * skip logic follow `wiki/decisions/Quality Gate.md`; this module owns which
 * steps each audit tier runs.
 */
import path from 'node:path';
import type {ProcessResult} from '../util/run-process.js';
import {runBoundedAsync} from './bounded-run.js';
import {isCliBundleInput} from './fix-generated.js';
import {undeclaredFilesStep, withNewFilesMarked} from './gate-new-files.js';
import {selectGatePaths} from './gate-path-pattern.js';
import {unfinishedPark} from './model.js';
import {oracleOutcome} from './oracle-notice.js';
import type {FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';
import {git, lines} from './step-helpers.js';

export {runBounded} from './bounded-run.js';

export {runBoundedAsync} from './bounded-run.js';

export type GateResult = {
  failedStep?: string;
  isPassing: boolean;
  logFile: string;
};

export type GateStep = {
  args: readonly string[];
  command: string;
  /** Added to the driver's environment for this step. */
  env?: Readonly<Record<string, string>>;
  /** Keeps all of the step's stdout in the gate log, not only its end. */
  isLoggedWhole?: boolean;
  /** Whether a step that did not fail says it tested nothing, so it is logged as skipped. */
  isSkipped?: (result: ProcessResult) => boolean;
  /** Whether the result fails the step, and what to add to the log; else a non-zero exit fails it. Exit 75 parks before either. */
  judge?: (result: ProcessResult) => {isFailing: boolean; log: string};
  name: string;
  timeoutSeconds: number;
};

/**
 * A step, or a function that builds it when `runSteps` reaches it, for a step
 * whose building has effects the steps before it must precede.
 */
export type PlannedGateStep = (() => GateStep) | GateStep;

type GateTier = 'final' | 'fix';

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

/**
 * Rebuilds the committed CLI bundles in the maintainer repository, so the
 * steps after it run the code the commit will hold.
 */
export const cliBundleStep: GateStep = {
  args: ['-C', '.gaia/cli', 'bundle'],
  command: 'pnpm',
  name: 'cli-bundle',
  timeoutSeconds: 300,
};

// Exit 2 is a copy on the audited branch that predates `--working-tree`, and
// 127 a branch without the script: neither is a finding, and CI still runs
// knip.
const KNIP_NOT_RUN_EXITS: readonly number[] = [2, 127];

export const fixTierSteps: readonly GateStep[] = [
  {
    args: ['typecheck'],
    command: 'pnpm',
    name: 'typecheck',
    timeoutSeconds: 900,
  },
  // The comparison the pre-push hook refuses a push on, made while a repair
  // can still answer it.
  {
    args: ['.gaia/scripts/push-knip.sh', '--working-tree', '.'],
    command: 'bash',
    isSkipped: ({stdout}) => !/^(?:PASS|PRE-EXISTING) {2}knip /m.test(stdout),
    judge: ({exitCode}) => ({
      isFailing: exitCode !== 0 && !KNIP_NOT_RUN_EXITS.includes(exitCode),
      log: '',
    }),
    name: 'knip',
    timeoutSeconds: 600,
  },
  {args: ['lint'], command: 'pnpm', name: 'lint', timeoutSeconds: 900},
  {args: ['test:ci'], command: 'pnpm', name: 'unit', timeoutSeconds: 1800},
];

export const maintainerFixTierSteps: readonly GateStep[] = [
  {
    args: ['.gaia/tests/verify-harness.sh', 'round'],
    command: 'bash',
    // The driver reads the over-limit files from the log, and the checks after
    // line-limit can print more than the log's tail holds.
    isLoggedWhole: true,
    name: 'verify-harness',
    // Shell-lint over the round's delta (whole tree when the delta touches a
    // shell-lint input), line-limit, the distribution checks, and, for each
    // that fails, a re-run on the merge base (line-limit: the audited head).
    timeoutSeconds: 1800,
  },
];

// The opening of the line dev-smoke.sh prints when it exits 0 with no server to test.
const DEV_SMOKE_SKIPPED = 'GAIA dev smoke: skipped';

export const finalTierSteps: readonly GateStep[] = [
  {args: ['pw'], command: 'pnpm', name: 'e2e', timeoutSeconds: 1800},
  {
    args: ['.gaia/scripts/dev-smoke.sh'],
    command: 'bash',
    isSkipped: ({stdout}) => stdout.startsWith(DEV_SMOKE_SKIPPED),
    name: 'dev-smoke',
    timeoutSeconds: 600,
  },
  {args: ['build'], command: 'pnpm', name: 'build', timeoutSeconds: 900},
];

const ORACLES_TIMEOUT_SECONDS = 1200;
const LOG_TAIL_CHARACTERS = 20_000;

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
  {
    manifestStep,
    paths,
    tier,
  }: {
    manifestStep?: () => GateStep;
    paths: readonly string[] | undefined;
    tier: GateTier;
  }
): readonly PlannedGateStep[] => {
  const isAffecting = isGateAffecting(context, tier, paths);

  if (tier === 'final') return isAffecting ? finalTierSteps : [];

  // The round measures a TypeScript file's growth from the pull request's base,
  // as CI does, and excuses one that already failed at the head the audit
  // started on. It measures every other file from that head, so a fix that takes
  // one past the limit from the base alone passes here and fails in CI.
  // The runner is the audited tree's own and may be older than this driver. An
  // older one reads only BASE, for every file, so BASE holds the head too.
  const harnessSteps = maintainerFixTierSteps.map((step) => ({
    ...step,
    env: {
      GAIA_VERIFY_LINE_LIMIT_AUDITED_HEAD: context.preAuditHead,
      GAIA_VERIFY_LINE_LIMIT_BASE: context.preAuditHead,
      GAIA_VERIFY_LINE_LIMIT_PULL_REQUEST_BASE: context.base,
    },
  }));
  const hasDelta = paths === undefined || paths.length > 0;
  // Built at its turn, after the bundle rebuild: building it stages the index
  // copy it reads, and a failure to stage must not pre-empt an earlier step's
  // failure, which a repair can fix.
  const maintainerSteps: PlannedGateStep[] =
    context.isMaintainerRepo && hasDelta ?
      [...(manifestStep ? [manifestStep] : []), ...harnessSteps]
    : [];
  // Ahead of value sets, which runs a bundle too. A failed build fails the
  // gate like any step, so a repair sees it.
  const isRebuildingBundles =
    context.isMaintainerRepo &&
    (paths === undefined || paths.some(isCliBundleInput));
  const leadSteps = [
    ...(isRebuildingBundles ? [cliBundleStep] : []),
    valueSetsStep,
  ];

  // The harness round covers shell and hook files no frontend pattern
  // selects, so it runs on any non-empty maintainer delta.
  if (!isAffecting) return [...leadSteps, ...maintainerSteps];

  // The harness round runs ahead of the `fixTierSteps`: it is cheaper;
  // its header in .gaia/tests/verify-harness.sh lists what it runs.
  return [...leadSteps, ...maintainerSteps, ...fixTierSteps];
};

// `pnpm pw` exits 75 when another run holds the Storybook lock, or when a
// Storybook server started without it is serving the build: no test ran, so
// there is nothing for a repair to fix.
const parkOnRefusal = (step: GateStep, {exitCode}: ProcessResult): void => {
  if (exitCode === 75) {
    throw unfinishedPark(
      `final gate: ${step.name} was refused while another run or Storybook server was using this checkout's Storybook build`
    );
  }
};

/** Runs `steps` in order, logging each, and stops at the first that fails. */
export const runSteps = async (
  context: FlowContext,
  {
    label,
    logFile,
    steps,
    tier,
  }: {
    label: string;
    logFile: string;
    steps: readonly PlannedGateStep[];
    tier: GateTier;
  }
): Promise<GateResult> => {
  const passed: string[] = [];
  const skipped: string[] = [];

  for (const planned of steps) {
    const step = typeof planned === 'function' ? planned() : planned;

    context.effects.appendFile(
      logFile,
      `===== ${step.name}: ${[step.command, ...step.args].join(' ')}\n`
    );

    // eslint-disable-next-line no-await-in-loop -- the tier stops at its first failing step
    const result = await runBoundedAsync(context, step.timeoutSeconds, {
      argv: [step.command, ...step.args],
      env: step.env && {...process.env, ...step.env},
    });

    // The output is logged before the judge, which may abandon the fix by
    // throwing; the judge's note goes last, since a repair reads the log's end.
    context.effects.appendFile(
      logFile,
      `${result.stdout.slice(step.isLoggedWhole ? 0 : -LOG_TAIL_CHARACTERS)}\n${result.stderr.slice(-LOG_TAIL_CHARACTERS)}\n===== ${step.name} exit ${result.exitCode}\n`
    );

    let verdict: ReturnType<NonNullable<GateStep['judge']>>;

    try {
      parkOnRefusal(step, result);
      verdict = step.judge?.(result) ?? {
        isFailing: result.exitCode !== 0,
        log: '',
      };
    } catch (error) {
      logEvent(context, {failed: step.name, kind: 'gate', label, tier});

      throw error;
    }

    if (verdict.log !== '') context.effects.appendFile(logFile, verdict.log);

    if (verdict.isFailing) {
      logEvent(context, {failed: step.name, kind: 'gate', label, tier});

      return {failedStep: step.name, isPassing: false, logFile};
    }

    (step.isSkipped?.(result) ? skipped : passed).push(step.name);
  }

  logEvent(context, {
    kind: 'gate',
    label,
    passed: passed.join(','),
    ...(skipped.length > 0 && {skipped: skipped.join(',')}),
    tier,
  });

  return {isPassing: true, logFile};
};

const runTier = async (
  context: FlowContext,
  {
    label,
    manifestStep,
    newFiles,
    tier,
  }: {
    label: string;
    manifestStep?: () => GateStep;
    /** The fix's declared pathspecs; `runGate` passes none, so its tier has no undeclared-files step. */
    newFiles?: readonly string[];
    tier: GateTier;
  }
): Promise<GateResult> => {
  const logFile = path.join(context.auditFolder, `gate-${label}.log`);
  const steps = [
    ...(newFiles ? [undeclaredFilesStep(context, newFiles)] : []),
    ...tierSteps(context, {
      manifestStep,
      paths: changedPaths(context, tier),
      tier,
    }),
  ];

  context.stage?.('Checks');

  const run = async (): Promise<GateResult> =>
    timeStage(context, 'Checks', async () =>
      runSteps(context, {label, logFile, steps, tier})
    );

  return withNewFilesMarked(context, newFiles ?? [], run);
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
): Promise<GateResult> => runTier(context, {label, tier});

/**
 * The fix tier, with `manifestStep` building its release manifest step in the
 * maintainer repository, and `newFiles`, the fix's declared pathspecs, with the
 * untracked files they name marked intent-to-add while it runs; throws when the
 * marks cannot come off. It opens by failing on an untracked file they leave out.
 */
export const runFixGate = async (
  context: FlowContext,
  label: string,
  {
    manifestStep,
    newFiles,
  }: {manifestStep: () => GateStep; newFiles: readonly string[]}
): Promise<GateResult> =>
  runTier(context, {label, manifestStep, newFiles, tier: 'fix'});

/**
 * Runs react-doctor, knip and the advisories over the audited change. The
 * table is advisory only: it is kept in the audit folder and never gates.
 */
export const runOracles = async (context: FlowContext): Promise<string> => {
  const script = path.join(
    context.machineryRoot,
    '.gaia/scripts/audit-frontend-oracles.sh'
  );
  const folder = path.join(context.auditFolder, 'oracles');
  const result = await timeStage(context, 'Oracles', async () =>
    runBoundedAsync(context, ORACLES_TIMEOUT_SECONDS, [
      'bash',
      script,
      '--root',
      context.root,
      '--base',
      context.base,
      '--out',
      folder,
    ])
  );
  // A timeout or failure must not read as a clean run with nothing to report.
  const failure =
    result.exitCode === 0 ?
      []
    : [
        `The oracle script did not finish (exit ${result.exitCode}); an oracle it did not reach did not run.`,
      ];
  const table = [result.stdout.trim(), ...failure]
    .filter((part) => part !== '')
    .join('\n\n');

  // The script prints its table and never writes it, so this is its only copy.
  context.effects.mkdir(folder);
  context.effects.writeFile(path.join(folder, 'results.md'), `${table}\n`);
  context.state.oracles = oracleOutcome(table);
  logEvent(context, {exitCode: result.exitCode, kind: 'oracles'});

  return table;
};
