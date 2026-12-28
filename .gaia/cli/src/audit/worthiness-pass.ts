/**
 * The last worthiness pass, after the final gate, and again after each later
 * fix. The
 * test judge beside the first review (`test-judge.ts`) has judged most tests by
 * then, so this one asks only about those with no verdict at their current
 * content, and about those whose stored complaint a later change may have met.
 * Its verdicts are recorded only: a `fix` or `delete` becomes a leftover for
 * `/gaia-residue`, never an edit, and the merge-time presence check stays the
 * independent second gate.
 */
import {freshStep} from './finding-names.js';
import {RE_REPORTED_NOTE} from './finding-notes.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, TEST_VALUE_SOURCE} from './state.js';
import {git} from './step-helpers.js';
import {
  evaluate,
  keepJudgedTests,
  pruneRecordedTests,
  recordVerdicts,
  routeFirst,
  routeOnce,
  runWorthinessStep,
  testOf,
} from './worthiness.js';
import type {RouteElement} from './worthiness.js';

// Routes the pass has nothing more to do with: a verdict that keeps the test,
// a test already settled, and one still waiting for the evaluator.
const QUIET_ROUTES = new Set(['evaluate', 'keep', 'settled']);

const isWeakTestOf = (
  finding: Finding,
  {file, fullName}: RouteElement
): boolean =>
  finding.source === TEST_VALUE_SOURCE &&
  file === finding.file &&
  fullName === finding.testName;

const isTightened = (finding: Finding, element: RouteElement): boolean =>
  finding.outcome === 'fixed' && isWeakTestOf(finding, element);

// A fix can meet a complaint with a second test and leave the judged one as it
// was, so the stored verdict still matches the test's content but predates the
// fix. The judge beside the review may also have left an outdated verdict
// unanswered.
const askAgain = (
  {state}: FlowContext,
  element: RouteElement
): RouteElement => {
  const complaint =
    state.findings.find((candidate) => isTightened(candidate, element))
      ?.failureScenario ??
    state.judgedTests?.find((judged) => testOf(judged) === testOf(element))
      ?.complaint;

  return complaint === undefined ? element : (
      {...element, complaint, route: 'evaluate'}
    );
};

// For the pass after a later fix: only what the pass before it got no new verdict on.
const askUnanswered = (
  {state}: FlowContext,
  element: RouteElement
): RouteElement => {
  const complaint = state.judgedTests?.find(
    (judged) => testOf(judged) === testOf(element)
  )?.complaint;

  return complaint === undefined ? element : (
      {...element, complaint, route: 'evaluate'}
    );
};

// A fix claimed to have tightened these, and the tests are still not worth keeping.
const reopenStillWeak = (
  {state}: FlowContext,
  pending: readonly RouteElement[]
): void => {
  for (const finding of state.findings) {
    if (pending.some((element) => isTightened(finding, element))) {
      finding.outcome = 'recorded';
      finding.isStillWeak = true;
    }
  }
};

// What the review of the audit's own fix found still wrong, which this pass's
// verdict does not overrule: it runs beside that review.
const isHeldByFixReview = ({admittedAs, notes, outcome}: Finding): boolean =>
  admittedAs === 'fix-break' ||
  (outcome === 'open' && notes.includes(RE_REPORTED_NOTE));

// subset of .gaia/cli/src/audit/state.ts#findingOutcomes
const NOT_FIXED: readonly Finding['outcome'][] = [
  'open',
  'polish',
  'recorded',
  'scope-exceeded',
];

// Another fix can meet a complaint whose own fix did not stand.
const closeNowKept = (
  {state}: FlowContext,
  elements: readonly RouteElement[],
  head: string | undefined
): void => {
  for (const finding of state.findings) {
    const named = elements.filter((element) => isWeakTestOf(finding, element));

    if (
      !isHeldByFixReview(finding) &&
      NOT_FIXED.includes(finding.outcome) &&
      named.length > 0 &&
      named.every(({route}) => route === 'keep')
    ) {
      finding.outcome = 'fixed';
      // The finding's review thread is answered only when it names a commit.
      finding.fixCommit = head;
    }
  }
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
    routed.map((element) =>
      isAfterLaterFix ?
        askUnanswered(context, element)
      : askAgain(context, element)
    ),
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

  const head = git(context, 'rev-parse', 'HEAD');
  const raisedAt = head.exitCode === 0 ? head.stdout.trim() : undefined;

  reopenStillWeak(context, pending);
  closeNowKept(context, elements, raisedAt);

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
 * parked. `isAfterLaterFix` is the pass after a later fix, which asks
 * only about tests with no verdict on their current content and those the pass
 * before it asked about again with no new verdict recorded.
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
