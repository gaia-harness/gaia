/**
 * The full test suite a fix commit owes, run apart from the gate so it can run
 * beside the fix review. A failure is a finding of the next fix round.
 */
import path from 'node:path';
import {porcelainZPaths} from '../util/git-status.js';
import type {ProcessResult} from '../util/run-process.js';
import {AuditStop, unfinishedPark} from './audit-stop.js';
import {TIMED_OUT_EXIT} from './effects.js';
import {runSteps} from './gate-steps.js';
import {unitStep} from './gate.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, SUITE_SOURCE, timeStage} from './state.js';
import {git, gitText} from './step-helpers.js';
import {owedCommit, settleSuiteOwed} from './suite-owed.js';
import {snapshotTree} from './tree-check.js';

/** How the reason of a park on a failing test suite starts; the summary says each blocks the merge. */
export const suiteFailureReasons = {
  changedTree: 'the test suite failed and changed the tree it ran in',
  owed: 'the full test suite fails',
  repaired: 'the full test suite still fails after its repair',
} as const;

export type SuiteContext = Pick<
  FlowContext,
  'auditFolder' | 'effects' | 'mainRoot' | 'pr' | 'root' | 'stage' | 'state'
>;

export type SuiteRun = {
  head: string;
  isPassing: boolean;
  /** It failed with a timeout, which a busy machine alone can cause. */
  isTimedOut: boolean;
  logFile: string;
};

/**
 * What a flow that runs the suite outside the gate knows of it. Its object is
 * shared by every copy of the flow context.
 */
export type SuiteState = {
  /** The one finding every failure of this run reuses. */
  finding?: Finding;
  /** The repair the run gets after its last round was spent. */
  isRepairSpent: boolean;
  /** The last recorded run. */
  last?: Pick<SuiteRun, 'head' | 'isPassing'>;
};

export const newSuiteState = (): SuiteState => ({isRepairSpent: false});

const TEST_TIMEOUT = /\b(?:Hook|Test) timed out in \d/;

/** What timed out, as the end of a sentence on the suite; undefined when nothing did. */
const timeoutOf = ({
  exitCode,
  stderr,
  stdout,
}: ProcessResult): string | undefined => {
  if (exitCode === TIMED_OUT_EXIT) {
    return `reached its time limit of ${unitStep.timeoutSeconds} seconds`;
  }

  return exitCode !== 0 && TEST_TIMEOUT.test(stdout + stderr) ?
      'had a test reach its time limit'
    : undefined;
};

const TREE_CHANGE = 'changed the tree it ran in';

/** Whether `failure` is the park for a suite that changed the tree. */
export const isSuiteTreeChange = (failure: unknown): boolean =>
  failure instanceof AuditStop && failure.message.includes(TREE_CHANGE);

// The branch, HEAD and tree come before the status in a tree snapshot.
const STATUS_START = 3;

const statusOf = (snapshot: string): string[] =>
  snapshot.split('\0').slice(STATUS_START);

const addedPaths = (before: string, after: string): string[] => {
  const earlier = new Set(statusOf(before));

  return porcelainZPaths(
    statusOf(after)
      .filter((record) => !earlier.has(record))
      .join('\0')
  );
};

// A failing suite's park is not unfinished only, so no comment on it can say
// nothing blocks the merge. A timeout is no failure, and the change it left
// stops the run before its rerun, so the reason names both.
const treeChangePark = (
  paths: readonly string[],
  {isPassing, timeout}: {isPassing: boolean; timeout: string | undefined}
): AuditStop => {
  const named = paths.length === 0 ? '' : `: ${paths.join(', ')}`;

  if (isPassing) {
    return unfinishedPark(`the test suite ${TREE_CHANGE}${named}`);
  }

  if (timeout !== undefined) {
    return unfinishedPark(
      `the test suite ${timeout} and ${TREE_CHANGE}${named}`
    );
  }

  return new AuditStop('parked', `${suiteFailureReasons.changedTree}${named}`);
};

/**
 * Runs the full suite on the tree as it stands and records nothing, since what
 * runs beside it may still be reading the audit's state. A suite that changes
 * the tree parks the run: a reviewer beside it would read the change.
 */
export const runSuite = async (
  context: SuiteContext,
  name: string
): Promise<SuiteRun> => {
  const {auditFolder, effects, root} = context;
  const logFile = path.join(auditFolder, `gate-suite-${name}.log`);
  const before = snapshotTree(effects, root);
  const head = git(context, 'rev-parse', 'HEAD').stdout.trim();
  let timeout: string | undefined;

  context.stage?.('Tests');

  const {isPassing} = await timeStage(context, 'Tests', async () =>
    runSteps(context, {
      label: `suite-${name}`,
      logFile,
      steps: [
        {
          ...unitStep,
          judge: (result) => {
            timeout = timeoutOf(result);

            return {isFailing: result.exitCode !== 0, log: ''};
          },
        },
      ],
      tier: 'suite',
    })
  );

  const after = snapshotTree(effects, root);

  if (after !== before) {
    throw treeChangePark(addedPaths(before, after), {isPassing, timeout});
  }

  return {head, isPassing, isTimedOut: timeout !== undefined, logFile};
};

/** Whether the run still has to run the suite on the head it stands on. */
export const isSuiteDue = (context: FlowContext): boolean => {
  const {suite} = context;

  if (suite === undefined || owedCommit(context) === undefined) return false;

  return suite.last?.head !== gitText(context, 'rev-parse', 'HEAD');
};

/**
 * The suite's finding while the suite is failing, open for a fix whatever the
 * last fixer said of it.
 */
export const failingSuite = ({suite}: FlowContext): Finding[] => {
  if (suite?.last?.isPassing !== false || suite.finding === undefined)
    return [];

  suite.finding.outcome = 'open';

  return [suite.finding];
};

const scenarioOf = (logFile: string): string =>
  `the full test suite (\`pnpm test:ci\`) fails; the log is ${logFile}, read its end`;

const recordFailure = (context: FlowContext, {logFile}: SuiteRun): Finding => {
  const earlier = context.suite?.finding;

  if (earlier !== undefined) {
    earlier.outcome = 'open';
    earlier.failureScenario = scenarioOf(logFile);
    earlier.notes.push('the test suite still fails after a fix');

    return earlier;
  }

  const [added] = addFindings(context, SUITE_SOURCE, [
    {
      failure_scenario: scenarioOf(logFile),
      file: '',
      severity: 'Major',
      summary: 'the full test suite fails',
    },
  ]);

  if (added === undefined) throw new Error('the suite failure was not added');

  added.challenger = 'stands';
  added.challengerText = 'a failing test suite is not challenged';

  return added;
};

/**
 * Records a suite's result: a pass clears what is owed and settles the failure
 * finding, whatever the fixer said of it; a failure opens it.
 */
export const recordSuite = (context: FlowContext, run: SuiteRun): void => {
  const {state, suite} = context;

  if (suite === undefined) return;

  logEvent(context, {
    head: run.head,
    isPassing: run.isPassing,
    isTimedOut: run.isTimedOut,
    kind: 'suite',
  });

  suite.last = {head: run.head, isPassing: run.isPassing};

  if (!run.isPassing) {
    suite.finding = recordFailure(context, run);

    return;
  }

  state.suitePassedHead = run.head;
  settleSuiteOwed(context, run.head);

  if (suite.finding !== undefined) suite.finding.outcome = 'fixed';
};

const suitePark = (reason: string): AuditStop =>
  new AuditStop('parked', reason);

/**
 * The run of suite `name` that counts: `first`, or its one rerun when it timed
 * out. Call it with nothing running beside.
 */
export const settleTimeout = async (
  context: SuiteContext,
  name: string,
  {first, run}: {first: SuiteRun; run: typeof runSuite}
): Promise<SuiteRun> =>
  first.isTimedOut ? run(context, `${name}-again`) : first;

/** Runs the suite with nothing beside it. */
const runSuiteAlone = async (
  context: SuiteContext,
  name: string,
  run: typeof runSuite
): Promise<SuiteRun> =>
  settleTimeout(context, name, {first: await run(context, name), run});

/** Runs and records the suite when it is due (`isSuiteDue`). */
export const runDueSuite = async (
  context: FlowContext,
  name: string,
  run: typeof runSuite
): Promise<void> => {
  if (isSuiteDue(context)) {
    recordSuite(context, await runSuiteAlone(context, name, run));
  }
};

/** Parks when the suite is still failing: no person's accept can clear a failing test. */
export const parkOnFailingSuite = (context: FlowContext): void => {
  if (context.suite?.last?.isPassing === false) {
    // A fixer's dispute may stand on the finding, which would list the failure
    // as refuted rather than as what blocks the merge.
    failingSuite(context);

    throw suitePark(suiteFailureReasons.repaired);
  }
};

/**
 * The end of any audit: when a commit still owes a suite, runs it, and parks
 * unless it passes. It is for a commit an earlier, stopped run left. One dropped
 * from the branch stays owed after a pass, so a head this run already passed on
 * is not run again.
 */
export const requireOwedSuite = async (
  context: SuiteContext
): Promise<void> => {
  if (owedCommit(context) === undefined) return;

  const head = git(context, 'rev-parse', 'HEAD').stdout.trim();

  if (context.state.suitePassedHead === head) return;

  const result = await runSuiteAlone(context, 'owed', runSuite);

  logEvent(context, {
    head: result.head,
    isPassing: result.isPassing,
    kind: 'suite-owed',
  });

  if (!result.isPassing) throw suitePark(suiteFailureReasons.owed);

  context.state.suitePassedHead = result.head;
  settleSuiteOwed(context, result.head);
};
