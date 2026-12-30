/**
 * The audit's quality gate tiers: the fix tier after every fix and the final
 * tier once before worthiness, plus the advisory oracles. The steps and the
 * skip logic follow `wiki/decisions/Quality Gate.md`, with two exceptions for
 * files its Quick check skips: a fix to a data file still runs the steps that
 * run code, and a final tier that already passed runs again for any later
 * change that could affect the build (`isGateAffecting`). This module owns
 * which steps each audit tier runs.
 */
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import type {ProcessResult} from '../util/run-process.js';
import {runBoundedAsync} from './bounded-run.js';
import {settleCheckedTree, startCheckedTree} from './commit-checks.js';
import {isCliBundleInput} from './fix-generated.js';
import {
  changedPaths,
  hasCodeChange,
  isGateAffecting,
  recordFinalPass,
} from './gate-changes.js';
import {undeclaredFilesStep, withNewFilesMarked} from './gate-new-files.js';
import {runSteps} from './gate-steps.js';
import type {
  GateResult,
  GateStep,
  GateTier,
  PlannedGateStep,
} from './gate-steps.js';
import {oracleOutcome} from './oracle-notice.js';
import type {FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';
import {git} from './step-helpers.js';
import {hasOpenWeakTest} from './weak-test-report.js';
import {storiesToCheck, UNREADABLE_EXIT} from './worthiness-route.js';

export {runBounded} from './bounded-run.js';

export {runBoundedAsync} from './bounded-run.js';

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

// An audited branch without the script, or with a copy that predates the flag,
// lints everything instead: CI and the commit hook do not cover every member.
const isOlderLintScript = ({exitCode, stderr}: ProcessResult): boolean =>
  (exitCode === 2 && stderr.includes('unknown argument: --working-tree')) ||
  (exitCode === 127 && stderr.includes('frontend-lint-delta.sh: No such file'));

// Lints what the branch changed. It fixes what it can, so it writes files.
export const lintStep: GateStep = {
  args: [
    '.gaia/scripts/frontend-lint-delta.sh',
    '--root',
    '.',
    '--working-tree',
  ],
  command: 'bash',
  fallback: {
    applies: isOlderLintScript,
    step: {args: ['lint'], command: 'pnpm', name: 'lint', timeoutSeconds: 900},
  },
  name: 'lint',
  timeoutSeconds: 900,
};

/** The lint step over the range the audit reviews. */
export const scopedLintStep = ({
  base,
}: Pick<FlowContext, 'base'>): GateStep => ({
  ...lintStep,
  args: [...lintStep.args, '--base', base],
});

// The web app's lint reads each route's generated types, which a new route has
// none of until this runs. The filter matches no folder outside the workspace,
// such as an example with nothing installed, and pnpm then exits 0.
const routeTypeSteps = (context: FlowContext): GateStep[] => {
  const listed = (verb: string, args: readonly string[]): string[] =>
    splitZStream(git(context, ...gitZArgs(verb, args)).stdout);
  const configs = [
    ...listed('ls-files', ['--', ':(glob)**/react-router.config.*']),
    // That config is optional, so an app without one is known by its Vite plugin.
    ...listed('grep', [
      '--no-color',
      '-l',
      '-F',
      '-e',
      '@react-router/dev/vite',
      '--',
      ':(glob)**/vite.config.*',
    ]),
  ];
  const folders = new Set(configs.map((config) => path.posix.dirname(config)));

  return [...folders].map((folder) => ({
    args: ['--filter', `./${folder}`, 'exec', 'react-router', 'typegen'],
    command: 'pnpm',
    name: 'route-types',
    timeoutSeconds: 300,
  }));
};

export const typecheckStep: GateStep = {
  args: ['typecheck'],
  command: 'pnpm',
  name: 'typecheck',
  timeoutSeconds: 900,
};

// Exit 2 is a copy on the audited branch that predates `--working-tree`, and
// 127 a branch without the script: neither is a finding, and CI still runs
// knip.
const KNIP_NOT_RUN_EXITS: readonly number[] = [2, 127];

// The comparison the pre-push hook refuses a push on, made while a repair can
// still answer it.
export const knipStep: GateStep = {
  args: ['.gaia/scripts/push-knip.sh', '--working-tree', '.'],
  command: 'bash',
  // The typecheck beside it removes and rewrites the generated route types,
  // and knip reports every import of one as unresolved while they are gone.
  isRetriedAlone: true,
  isSkipped: ({stdout}) => !/^(?:PASS|PRE-EXISTING) {2}knip /m.test(stdout),
  judge: ({exitCode}) => ({
    isFailing: exitCode !== 0 && !KNIP_NOT_RUN_EXITS.includes(exitCode),
    log: '',
  }),
  name: 'knip',
  timeoutSeconds: 600,
};

/** The full test suite. */
export const unitStep: GateStep = {
  args: ['test:ci'],
  command: 'pnpm',
  name: 'unit',
  timeoutSeconds: 1800,
};

export const maintainerFixTierSteps: readonly GateStep[] = [
  {
    args: ['.gaia/tests/verify-harness.sh', 'round'],
    command: 'bash',
    // The driver takes the line-limit failure out of the log it shows a repair
    // (`fix-length.ts`), and the checks after that one can print more than the
    // log's tail holds.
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

// Only files this fix changed or reports fixed: any other unreadable story would
// fail every fix. A step that could not check, such as one from before the
// `readable` verb (exit 2), is logged as skipped, and the check at the run's end
// then still stands.
const readableStoriesSteps = (
  {machineryRoot, state}: FlowContext,
  paths: readonly string[] | undefined
): readonly GateStep[] => {
  const stories = storiesToCheck(paths, state.storiesClaimedFixed);

  return stories.length === 0 ?
      []
    : [
        {
          args: [
            path.join(machineryRoot, '.gaia/scripts/worthiness-step.sh'),
            'readable',
            '--root',
            '.',
            ...stories,
          ],
          command: 'bash',
          isSkipped: ({exitCode}) =>
            exitCode !== 0 && exitCode !== UNREADABLE_EXIT,
          judge: ({exitCode}) => ({
            isFailing: exitCode === UNREADABLE_EXIT,
            log:
              exitCode === UNREADABLE_EXIT ?
                'The merge gate refuses a story file whose tests it cannot read. Rewrite each named story in a supported shape: `wiki/decisions/Stories as Tests.md`.\n'
              : '',
          }),
          name: 'readable-stories',
          timeoutSeconds: 300,
        },
      ];
};

const ORACLES_TIMEOUT_SECONDS = 1200;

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

  // The round measures each file's growth from the pull request's base, as CI
  // does, and excuses one that already failed at the head the audit started on.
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
  const isMaintainerDelta = context.isMaintainerRepo && paths?.length !== 0;
  // A failed build fails the gate like any step, so a repair sees it.
  const isRebuildingBundles =
    context.isMaintainerRepo &&
    (paths === undefined || paths.some(isCliBundleInput));

  // The harness round covers shell and hook files no frontend pattern
  // selects, so it runs on any non-empty maintainer delta.
  const readingSteps = (): {sideBySide: readonly GateStep[]} => {
    const hasCode = hasCodeChange(context, {isAffecting});

    if (hasCode) startCheckedTree(context);

    return {
      sideBySide: [
        ...(hasCode ? [typecheckStep, knipStep] : []),
        ...readableStoriesSteps(context, paths),
        ...(isMaintainerDelta ? harnessSteps : []),
      ],
    };
  };

  return [
    // The steps that write files come before the ones that read them, and the
    // bundles before value sets, which runs one. The exception is the typecheck,
    // which rewrites the route types beside knip (`isRetriedAlone`).
    ...(isRebuildingBundles ? [cliBundleStep] : []),
    ...(isAffecting ?
      [...routeTypeSteps(context), scopedLintStep(context)]
    : []),
    valueSetsStep,
    // Built at its turn: building it stages the index copy it reads, and a
    // failure to stage must not pre-empt an earlier step's failure, which a
    // repair can fix.
    ...(isMaintainerDelta && manifestStep ? [manifestStep] : []),
    readingSteps,
    // A flow that carries a suite state runs the suite beside the fix review,
    // except with an open weak test: a tightened test that fails has to fail
    // here, where only its own fix is undone.
    // A data file the gate pattern does not match can still fail a test.
    ...(context.suite === undefined || hasOpenWeakTest(context.state) ?
      [
        () => ({
          sideBySide: hasCodeChange(context, {isAffecting}) ? [unitStep] : [],
        }),
      ]
    : []),
  ];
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
    /** The declared paths the fix's commit stages; `runGate` passes none, so its tier has no undeclared-files step. */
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

  const run = async (): Promise<GateResult> => {
    const result = await timeStage(context, 'Checks', async () =>
      runSteps(context, {label, logFile, steps, tier})
    );

    if (tier === 'fix') settleCheckedTree(context, result);
    else if (result.isPassing) recordFinalPass(context);

    return result;
  };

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
 * maintainer repository, and `newFiles`, the declared paths its commit stages, with the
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
