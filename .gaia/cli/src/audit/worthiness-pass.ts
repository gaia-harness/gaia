/**
 * The last worthiness pass, after the final gate, and again after each later
 * fix. The
 * test judge beside the first review (`test-judge.ts`) has judged most tests by
 * then, so this one asks only about those with no verdict at their current
 * content, those asked again with no new verdict recorded, and the weak tests a
 * fix round says it fixed (`weak-tests.ts`).
 * Its verdicts are recorded only: a `fix` or `delete` becomes a leftover for
 * `/gaia-residue`, never an edit, and the merge-time presence check stays the
 * independent second gate.
 */
import {freshStep} from './finding-names.js';
import type {Finding, FlowContext} from './state.js';
import {isWeakTest, logEvent} from './state.js';
import {git} from './step-helpers.js';
import {dropWeakTests} from './weak-tests.js';
import {testOf} from './worthiness-route.js';
import type {RouteElement} from './worthiness-route.js';
import {
  evaluate,
  keepJudgedTests,
  pruneRecordedTests,
  recordVerdicts,
  routeFirst,
  routeOnce,
  runWorthinessStep,
} from './worthiness.js';

// Routes the pass has nothing more to do with: a verdict that keeps the test,
// a test already settled, and one still waiting for the evaluator.
const QUIET_ROUTES = new Set(['evaluate', 'keep', 'settled']);

// A fixed weak test's finding, whose fix this pass judges.
const isFixedWeakTest = (
  finding: Finding,
  {file, fullName}: RouteElement
): boolean =>
  isWeakTest(finding) &&
  finding.outcome === 'fixed' &&
  file === finding.file &&
  fullName === finding.testName;

// Asks again about a test the judge beside the review, or the pass before this
// one, got no new verdict on, and about a weak test whose fix left it as it was,
// as by adding a second test: its stored verdict still matches but predates the fix.
const askAgain = (
  {state}: FlowContext,
  element: RouteElement
): RouteElement => {
  const complaint =
    state.judgedTests?.find((judged) => testOf(judged) === testOf(element))
      ?.complaint ??
    (element.verdict === 'fix' ?
      state.findings.find((finding) => isFixedWeakTest(finding, element))
        ?.failureScenario
    : undefined);

  return complaint === undefined ? element : (
      {...element, complaint, route: 'evaluate'}
    );
};

const settleAsLeftover = (
  context: FlowContext,
  element: RouteElement,
  raisedAt: string | undefined
): void => {
  const reason = element.artifact ?? element.route;
  const firstLine = element.firstLine > 0 ? element.firstLine : 1;

  runWorthinessStep(context, 'settle', [
    '--run-folder',
    context.runFolder,
    '--file',
    element.file,
    '--full-name',
    element.fullName,
    '--signal',
    element.signal,
    '--as',
    'residual',
    '--first-line',
    String(firstLine),
    '--reason',
    reason,
  ]);
  context.state.leftovers.push({
    class: `worthiness/${element.route}`,
    line: firstLine,
    path: element.file,
    ...(raisedAt === undefined ? {} : {raisedAt}),
    summary: `${element.fullName}: ${reason}`,
    test: {fullName: element.fullName, signal: element.signal},
  });
};

/** Whether every asked test has a recorded verdict. */
const evaluateAndRecord = async (
  context: FlowContext,
  elements: readonly RouteElement[],
  step: string
): Promise<boolean> => {
  const asked = await evaluate(context, elements, step);
  const recordExit = recordVerdicts(context, asked);

  if (!asked.isOk || recordExit !== 0) {
    context.state.tests.push(
      `The test value check's evaluator ${asked.isOk ? 'answered' : 'failed'} and its record step exited ${recordExit}.`
    );
  }

  return recordExit === 0;
};

/** Asks about the tests in `routed` that need it, and routes again; `outdated` holds those asked about again that got no new verdict, each with its complaint. */
const askEvaluator = async (
  context: FlowContext,
  routed: readonly RouteElement[],
  step: string
): Promise<
  | undefined
  | {
      asked: ReadonlySet<string>;
      elements: readonly RouteElement[];
      outdated: ReadonlyMap<string, string>;
    }
> => {
  const toAsk = routed.filter(({route}) => route === 'evaluate');

  if (toAsk.length === 0) {
    return {asked: new Set(), elements: routed, outdated: new Map()};
  }

  const isRecorded = await evaluateAndRecord(context, routed, step);
  const elements = routeOnce(context);

  // routeOnce has recorded the failure; overwriting it with a count would
  // say no test needed checking while the evaluated ones went unjudged.
  if (elements === undefined) return undefined;

  return {
    asked: new Set(toAsk.map(testOf)),
    elements,
    outdated: new Map(
      toAsk.flatMap((element) =>
        isRecorded || element.complaint === undefined ?
          []
        : [[testOf(element), element.complaint] as const]
      )
    ),
  };
};

const judgeTests = async (
  context: FlowContext,
  {isAfterLaterFix}: {isAfterLaterFix: boolean}
): Promise<void> => {
  const routed =
    context.state.judgedTests === undefined ?
      routeFirst(context)
    : routeOnce(context);

  if (routed === undefined) return;

  const answer = await askEvaluator(
    context,
    routed.map((element) => askAgain(context, element)),
    // Its own files, so no verdict of a pass before it is read as new.
    isAfterLaterFix ? freshStep(context, 'worthiness-after-fix') : 'worthiness'
  );

  if (answer === undefined) return;

  const {asked, elements, outdated} = answer;

  keepJudgedTests(
    context,
    elements.map((element) => {
      const complaint = outdated.get(testOf(element));

      return complaint === undefined ? element : {...element, complaint};
    }),
    asked
  );

  const weak = elements.filter(({route}) => !QUIET_ROUTES.has(route));
  const pending = weak.filter((element) => !outdated.has(testOf(element)));
  const notJudgedAgain = weak.length - pending.length;
  // Still `evaluate` after the evaluator ran: no verdict was recorded for these.
  const unjudged = elements.filter(({route}) => route === 'evaluate').length;

  // The row lists it, so a finding that says it is fixed would be false.
  dropWeakTests(context, (finding) =>
    elements.some(
      (element) =>
        (element.verdict === 'fix' || element.verdict === 'delete') &&
        !outdated.has(testOf(element)) &&
        isFixedWeakTest(finding, element)
    )
  );

  const head = git(context, 'rev-parse', 'HEAD');
  const raisedAt = head.exitCode === 0 ? head.stdout.trim() : undefined;

  for (const element of pending) settleAsLeftover(context, element, raisedAt);

  const earlier = context.state.testValue;
  const recordedEarlier =
    isAfterLaterFix && earlier !== undefined && 'recorded' in earlier ?
      earlier.recorded
    : 0;

  context.state.testValue = {
    checked: elements.length - unjudged - notJudgedAgain,
    recorded: recordedEarlier + pending.length,
    ...(notJudgedAgain > 0 ? {notJudgedAgain} : {}),
    ...(unjudged > 0 ? {unjudged} : {}),
  };
  logEvent(context, {
    kind: 'worthiness',
    leftovers: pending.length,
    routed: elements.length,
  });
};

/**
 * Runs the last worthiness pass; a script that cannot answer is recorded, never
 * parked.
 */
export const runWorthiness = async (
  context: FlowContext,
  {isAfterLaterFix = false}: {isAfterLaterFix?: boolean} = {}
): Promise<void> => {
  // First, so each row sits at its test's current line before settle writes
  // beside it; the rows themselves are read back as the run publishes.
  pruneRecordedTests(context);
  await judgeTests(context, {isAfterLaterFix});
};
