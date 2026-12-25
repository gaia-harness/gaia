/**
 * The full test suite a fix commit owes, run apart from the gate so it can run
 * beside the fix review. A failure is a finding of the next fix round.
 */
import path from 'node:path';
import type {ProcessResult} from '../util/run-process.js';
import {TIMED_OUT_EXIT} from './effects.js';
import {runSteps} from './gate-steps.js';
import {unitStep} from './gate.js';
import {AuditStop, unfinishedPark} from './model.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, SUITE_SOURCE, timeStage} from './state.js';
import {gitText} from './step-helpers.js';
import {owedCommit, settleSuiteOwed} from './suite-owed.js';
import {snapshotTree} from './tree-check.js';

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
  /** The head it last failed on; unset once it passes. */
  failedHead?: string;
  /** The one finding every failure of this run reuses. */
  finding?: Finding;
  /** The repair the run gets after its last round was spent. */
  isRepairSpent: boolean;
  /** The head it last passed on. */
  passedHead?: string;
};

export const newSuiteState = (): SuiteState => ({isRepairSpent: false});

const TEST_TIMEOUT = /\b(?:Hook|Test) timed out in \d/;

const isTimeout = ({exitCode, stderr, stdout}: ProcessResult): boolean =>
  exitCode === TIMED_OUT_EXIT ||
  (exitCode !== 0 && TEST_TIMEOUT.test(stdout + stderr));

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
  const head = effects
    .run('git', ['-C', root, 'rev-parse', 'HEAD'])
    .stdout.trim();
  let isTimedOut = false;

  context.stage?.('Tests');

  const {isPassing} = await timeStage(context, 'Tests', async () =>
    runSteps(context, {
      label: `suite-${name}`,
      logFile,
      steps: [
        {
          ...unitStep,
          judge: (result) => {
            isTimedOut = isTimeout(result);

            return {isFailing: result.exitCode !== 0, log: ''};
          },
        },
      ],
      tier: 'suite',
    })
  );

  if (snapshotTree(effects, root) !== before) {
    throw unfinishedPark('the test suite changed the tree it ran in');
  }

  return {head, isPassing, isTimedOut, logFile};
};

/** Whether the run still has to run the suite on the head it stands on. */
export const isSuiteDue = (context: FlowContext): boolean => {
  const {suite} = context;

  if (suite === undefined || owedCommit(context) === undefined) return false;

  const head = gitText(context, 'rev-parse', 'HEAD');

  return suite.passedHead !== head && suite.failedHead !== head;
};

/**
 * The suite's finding while the suite is failing, open for a fix whatever the
 * last fixer said of it.
 */
export const failingSuite = ({suite}: FlowContext): Finding[] => {
  if (suite?.failedHead === undefined || suite.finding === undefined) return [];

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
  const {suite} = context;

  if (suite === undefined) return;

  logEvent(context, {
    head: run.head,
    isPassing: run.isPassing,
    isTimedOut: run.isTimedOut,
    kind: 'suite',
  });

  if (!run.isPassing) {
    suite.finding = recordFailure(context, run);
    suite.failedHead = run.head;

    return;
  }

  settleSuiteOwed(context, run.head);
  suite.passedHead = run.head;
  suite.failedHead = undefined;

  if (suite.finding !== undefined) suite.finding.outcome = 'fixed';
};

const suitePark = (reason: string): AuditStop =>
  new AuditStop('parked', reason);

/** Runs the suite with nothing beside it; a timeout gets one rerun, whose result counts. */
const runSuiteAlone = async <Context extends SuiteContext>(
  context: Context,
  name: string,
  run: typeof runSuite
): Promise<SuiteRun> => {
  const first = await run(context, name);

  return first.isTimedOut ? run(context, `${name}-again`) : first;
};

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
  if (context.suite?.failedHead !== undefined) {
    throw suitePark('the full test suite still fails after its repair');
  }
};

/**
 * The end of any audit: when a commit still owes a suite, runs it, and parks
 * unless it passes. A flow that ran its own suites leaves nothing owed, so this
 * is for a commit an earlier, stopped run left.
 */
export const requireOwedSuite = async (
  context: SuiteContext,
  run: typeof runSuite = runSuite
): Promise<void> => {
  if (owedCommit(context) === undefined) return;

  const result = await runSuiteAlone(context, 'owed', run);

  logEvent(context, {
    head: result.head,
    isPassing: result.isPassing,
    kind: 'suite-owed',
  });

  if (!result.isPassing) throw suitePark('the full test suite fails');

  settleSuiteOwed(context, result.head);
};
