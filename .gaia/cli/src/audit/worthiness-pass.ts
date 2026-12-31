/**
 * The last worthiness pass, after the final gate, and again after each later
 * fix. It asks no model: the test judge beside the first review
 * (`test-judge.ts`) gives the run's only verdicts. This pass lists a `fix` or
 * `delete` in the ledger as a leftover for `/gaia-residue`, and records each test
 * with no verdict at its current content as `unjudged`, so the summary counts it
 * and the next audit's test judge takes it. It edits nothing. When no fix round
 * has run yet, the next one can still tighten a test the judge found weak
 * (`weakTestTargets`). The merge-time presence check stays the independent second
 * gate.
 */
import path from 'node:path';
import {plural} from './comment-format.js';
import type {Finding, FlowContext} from './state.js';
import {isWeakTest, logEvent} from './state.js';
import {git} from './step-helpers.js';
import {dropWeakTests} from './weak-tests.js';
import {testOf} from './worthiness-route.js';
import type {RouteElement} from './worthiness-route.js';
import {
  keepJudgedTests,
  pruneRecordedTests,
  routeFirst,
  routeOnce,
  runWorthinessStep,
} from './worthiness.js';

// The verdict of a test no judge has judged, as the ledger writer names it.
const UNJUDGED = 'unjudged';

const NOT_RECORDED = 'could not be recorded as not judged';

// Routes that are no leftover: a verdict that keeps the test, a test already
// settled, and one that waits for the next audit's test judge.
const QUIET_ROUTES = new Set(['evaluate', 'keep', 'settled']);

/** Whether `finding` is the fixed weak-test finding of that test. */
export const isFixedWeakTest = (
  finding: Finding,
  {file, fullName}: Pick<RouteElement, 'file' | 'fullName'>
): boolean =>
  isWeakTest(finding) &&
  finding.outcome === 'fixed' &&
  file === finding.file &&
  fullName === finding.testName;

// Marks a verdict that is out of date: one the judge beside the review was asked
// about again and did not renew, and one on a weak test whose fix left it as it
// was, as by adding a second test, so it still matches but predates the fix.
const markOutdated = (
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

const unjudgedFile = (auditFolder: string): string =>
  path.join(auditFolder, 'unjudged', 'verdicts.json');

const reasonUnjudged = (
  {judgedTests}: FlowContext['state'],
  element: RouteElement
): string =>
  (
    judgedTests?.some(
      (judged) =>
        judged.isNewVerdict === true && testOf(judged) === testOf(element)
    )
  ) ?
    'the test judge gave no verdict'
  : 'no test judge has read it since it last changed';

/** Records each of `elements` as not judged, unless the ledger says so already. */
const recordUnjudged = (
  context: FlowContext,
  elements: readonly RouteElement[]
): void => {
  const toRecord = elements.filter(({verdict}) => verdict !== UNJUDGED);
  const {auditFolder, effects, root, state} = context;

  // Each pass tries every unrecorded test again, so its note replaces the last.
  state.tests = state.tests.filter((note) => !note.includes(NOT_RECORDED));

  if (toRecord.length === 0) return;

  const file = unjudgedFile(auditFolder);

  effects.mkdir(path.dirname(file));
  effects.writeFile(
    file,
    JSON.stringify(
      toRecord.map((element) => ({
        artifact: reasonUnjudged(state, element),
        file: element.file,
        fullName: element.fullName,
        // Tells apart two tests in one file that share a name.
        signal: element.signal,
        verdict: UNJUDGED,
      }))
    )
  );

  const {exitCode, stderr} = runWorthinessStep(context, 'record', [
    '--root',
    root,
    '--verdicts',
    file,
  ]);

  logEvent(context, {
    kind: 'worthiness-unjudged',
    recordExit: exitCode,
    tests: toRecord.length,
    ...(exitCode === 0 ? {} : {stderr: stderr.trim()}),
  });

  // The step comes from the merge base, and one from before this verdict refuses it.
  if (exitCode !== 0) {
    state.tests.push(
      `${plural(toRecord.length, 'changed test')} ${NOT_RECORDED}: the record step exited ${exitCode}. The merge refuses until each has a verdict, by .claude/skills/gaia/references/worthiness-step.md.`
    );
  }
};

const settleTests = (
  context: FlowContext,
  {isAfterLaterFix}: {isAfterLaterFix: boolean}
): void => {
  const routed =
    context.state.judgedTests === undefined ?
      routeFirst(context)
    : routeOnce(context);

  if (routed === undefined) return;

  const elements = routed.map((element) => markOutdated(context, element));
  const toJudge = elements.filter(({route}) => route === 'evaluate');
  // One with a complaint has a verdict at its current content, which the merge
  // gate accepts, so only the others need a line.
  const unjudged = toJudge.filter(({complaint}) => complaint === undefined);
  const notJudgedAgain = toJudge.length - unjudged.length;

  recordUnjudged(context, unjudged);
  keepJudgedTests(context, elements, new Set());

  // The row lists it, so a finding that says it is fixed would be false.
  dropWeakTests(context, (finding) =>
    elements.some(
      (element) =>
        (element.verdict === 'fix' || element.verdict === 'delete') &&
        element.complaint === undefined &&
        isFixedWeakTest(finding, element)
    )
  );

  const pending = elements.filter(({route}) => !QUIET_ROUTES.has(route));
  const head = git(context, 'rev-parse', 'HEAD');
  const raisedAt = head.exitCode === 0 ? head.stdout.trim() : undefined;

  for (const element of pending) settleAsLeftover(context, element, raisedAt);

  const earlier = context.state.testValue;
  const recordedEarlier =
    isAfterLaterFix && earlier !== undefined && 'recorded' in earlier ?
      earlier.recorded
    : 0;

  context.state.testValue = {
    checked: elements.length - toJudge.length,
    recorded: recordedEarlier + pending.length,
    ...(notJudgedAgain > 0 ? {notJudgedAgain} : {}),
    ...(unjudged.length > 0 ? {unjudged: unjudged.length} : {}),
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
  settleTests(context, {isAfterLaterFix});
};
