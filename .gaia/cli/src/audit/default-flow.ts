/**
 * The default audit: one review against the brief, one fix round on what it
 * and the test judge beside it raised, then the final gate with at most one
 * repair. The last worthiness pass, one review of what the audit itself
 * committed and the CI wait then run side by side, and what the last two find is
 * fixed as `settleHead` says. No PR review.
 * After the first fix, a challenger takes one look at each non-security Major
 * still open on a protected path; a refute or downgrade removes only that
 * finding's reason to escalate, and the judge rules only on a requirement
 * conflict it raises. Then the specialist-audit signal decides whether the
 * specialist audit is offered; unattended, a fired signal runs the specialist
 * flow on top of the default fix instead of the default tail, since nobody is
 * there to be offered it.
 */
import {settleAcceptedConflicts} from './accept-settle.js';
import {AuditStop} from './audit-stop.js';
import {openFixBreaks} from './carried-breaks.js';
import {challengeFindings, confirmedFindings, publicName} from './challenge.js';
import {waitForCi} from './ci.js';
import {VERDICT_TEXT_LIMIT} from './citation.js';
import {
  openCiFindings,
  parkOnOpenCi,
  parkOnUnfixableCi,
} from './default-flow-ci.js';
import {checkDirection} from './direction-check.js';
import {parkOnDiscardedTest} from './discarded-test.js';
import {isProtectedPath} from './fix-commit.js';
import {repairFinalGate} from './fix-final-gate.js';
import type {FixOutcome} from './fix.js';
import {runFix} from './fix.js';
import {flowSteps} from './flow-steps.js';
import {settleConflicts} from './judge.js';
import {
  parkOnFixBreaks,
  parkOnLeftovers,
  parkOnStanding,
  settleLeftovers,
  unrepairedBreaks,
} from './leftover-settle.js';
import type {OwnFixReviews} from './own-fix-review.js';
import {
  areReviewsSpent,
  reviewOwnFixes,
  startOwnFixReviews,
} from './own-fix-review.js';
import {recordPreexisting} from './preexisting-settle.js';
import {runProseCheck} from './prose-check.js';
import {admitRequirementBreaks} from './requirement-admit.js';
import {fixRound} from './run-repair.js';
import {runReview} from './run-review.js';
import {isHeldAsSecurity} from './run-security.js';
import {runFlow} from './run.js';
import {firstReviewRange} from './scoped-review.js';
import {fulfilledOrThrow} from './side-by-side.js';
import {specialistAuditSignal} from './signal.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {gitText} from './step-helpers.js';
import {isEvaluatorTreeChange, reviewWithTestJudge} from './test-judge.js';
import {snapshotTree} from './tree-check.js';
import {runWorthiness} from './worthiness-pass.js';

/** The steps the default flow orders; vitest swaps in fakes. */
export type DefaultFlowSteps = {
  challengeFindings: typeof challengeFindings;
  checkDirection: typeof checkDirection;
  isProtectedPath: typeof isProtectedPath;
  recordPreexisting: typeof recordPreexisting;
  repairFinalGate: typeof repairFinalGate;
  runFix: typeof runFix;
  runProseCheck: typeof runProseCheck;
  runReview: typeof runReview;
  runSpecialistFlow: typeof runFlow;
  runWorthiness: typeof runWorthiness;
  specialistAuditSignal: typeof specialistAuditSignal;
  waitForCi: typeof waitForCi;
};

const defaultFlowSteps: DefaultFlowSteps = {
  challengeFindings,
  checkDirection,
  isProtectedPath,
  recordPreexisting,
  repairFinalGate,
  runFix,
  runProseCheck,
  runReview,
  runSpecialistFlow: runFlow,
  runWorthiness,
  specialistAuditSignal,
  waitForCi,
};

// The default bound: one repair for the final gate, where the specialist
// flow allows one per failing step and two in all.
const DEFAULT_FINAL_GATE_REPAIRS = 1;

const escalate = async (
  context: FlowContext,
  steps: DefaultFlowSteps,
  reasons: readonly string[]
): Promise<void> => {
  const reason = `audit, then specialist: ${reasons.join('; ')}`;

  logEvent(context, {kind: 'escalated', reasons});
  // The specialist reviews read a new head, whose first fix waits for its CI too.
  context.state.isCiCollected = false;
  await steps.runSpecialistFlow(context, {
    ...flowSteps,
    routeAudit: () => ({reason, route: 'specialist'}),
  });
};

// Whether the run's end is already decided, so its CI wait would gain nothing.
const isParking = (context: FlowContext): boolean => {
  // A break already left unrepaired, as by the fix of one an earlier run left.
  if (unrepairedBreaks(context.state.findings, context.state).length > 0) {
    return true;
  }

  try {
    parkOnStanding(context);

    return false;
  } catch (error) {
    if (error instanceof AuditStop) return true;

    throw error;
  }
};

// The last test check, the review of what the audit committed and the CI wait,
// side by side: both what a repair takes and what CI found are known before one
// fix takes them all.
const checkHead = async (
  context: FlowContext,
  steps: DefaultFlowSteps,
  {fix, reviews}: {fix?: FixOutcome; reviews: OwnFixReviews}
): Promise<{
  failures: readonly Finding[];
  isCiSkipped: boolean;
  toRepair: readonly Finding[];
}> => {
  await steps.recordPreexisting(context, context.state.findings);

  const isCiSkipped = isParking(context);
  const treeBefore = snapshotTree(context.effects, context.root);
  // The pass before a fix has not read a test that fix changed.
  const judging =
    fix === undefined ? steps.runWorthiness(context)
    : fix.isCommitted ? steps.runWorthiness(context, {isAfterLaterFix: true})
    : Promise.resolve();
  const reading: FlowContext = {
    ...context,
    beside: {
      isOwnTreeChange: isEvaluatorTreeChange,
      settled: judging,
      treeBefore,
    },
  };
  const [judged, reviewed, waited] = await Promise.allSettled([
    judging,
    reviewOwnFixes({context, reading, steps}, reviews),
    isCiSkipped ? undefined : steps.waitForCi(context),
  ]);
  const isWaitParked =
    judged.status === 'fulfilled' &&
    reviewed.status === 'fulfilled' &&
    waited.status === 'rejected' &&
    waited.reason instanceof AuditStop &&
    waited.reason.verdict === 'parked';
  let ciResult = waited;

  // The wait's park names no break, so a break is repaired first, and the wait
  // after the repair parks again; with no review left, the park names it.
  if (isWaitParked) {
    const {message} = waited.reason as AuditStop;

    if (areReviewsSpent(reviews) || reviewed.value.length === 0) {
      parkOnFixBreaks(context, {also: message});
    } else {
      logEvent(context, {kind: 'ci-wait-park-deferred', reason: message});
      ciResult = {status: 'fulfilled', value: undefined};
    }
  }

  const [, toRepair, ci] = fulfilledOrThrow(context, [
    judged,
    reviewed,
    ciResult,
  ]);

  return {
    failures: ci?.kind === 'new-failures' ? ci.findings : [],
    isCiSkipped,
    toRepair,
  };
};

// What the one repair takes. It also takes a CI failure an earlier fix left
// open, and a break left unrepaired (as by the first fix of one an earlier run
// left), which would else park the run before the second review read the repair.
const repairTargets = (
  context: FlowContext,
  {
    failures,
    toRepair,
  }: {failures: readonly Finding[]; toRepair: readonly Finding[]}
): Finding[] => {
  const left = unrepairedBreaks(context.state.findings, context.state);

  for (const broken of left) broken.outcome = 'open';

  return [
    ...new Set([...toRepair, ...left, ...openCiFindings(context), ...failures]),
  ];
};

// Checks the head until nothing is left to fix. What the first review of the
// audit's own commits and CI found takes one fix. A CI failure gets one of its
// own, and goes again only with what a review found, never once no review is
// left to read the fix.
const settleHead = async (
  context: FlowContext,
  steps: DefaultFlowSteps
): Promise<void> => {
  // Every commit after this one is the audit's own.
  const reviews = startOwnFixReviews(context.preAuditHead);
  let fix: FixOutcome | undefined;
  let isCiFixSpent = false;

  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- each check reads the head the fix before it left
    const {failures, isCiSkipped, toRepair} = await checkHead(context, steps, {
      fix,
      reviews,
    });
    const isLast = areReviewsSpent(reviews);

    if (isLast) parkOnFixBreaks(context, {isEveryStageRun: true});

    parkOnUnfixableCi(failures, {isCiFixSpent, isLast, toRepair});

    const isRepair = !isLast && toRepair.length > 0;
    const targets =
      isRepair ? repairTargets(context, {failures, toRepair}) : failures;

    if (targets.length === 0) {
      // The last settle, after another look at what the base already has, parks
      // on what is left. No run may reach it with its CI wait skipped.
      if (!isCiSkipped) return;

      parkOnFixBreaks(context);
      parkOnOpenCi(context);
      parkOnLeftovers(context);
    }

    isCiFixSpent ||= failures.length > 0;
    // eslint-disable-next-line no-await-in-loop -- as above
    fix = await steps.runFix(context, isRepair ? 'fix-review' : 'ci', targets);
    parkOnDiscardedTest(context);
    // eslint-disable-next-line no-await-in-loop -- as above
    await steps.runProseCheck(context, fix.before);
    parkOnDiscardedTest(context);
    parkOnFixBreaks(context);
  }
};

// A refute must cite `file:line`, since it throws the finding out with no
// human review.
const challengeProtectedMajors = async (
  context: FlowContext,
  steps: DefaultFlowSteps
): Promise<void> => {
  const protectedMajors = confirmedFindings(context.state.findings).filter(
    (finding) =>
      !isHeldAsSecurity(context.state.findings, finding) &&
      finding.severity === 'Major' &&
      steps.isProtectedPath(context, finding.file)
  );

  if (protectedMajors.length === 0) return;

  logEvent(context, {
    count: protectedMajors.length,
    kind: 'protected-major-challenge',
  });

  await steps.challengeFindings(context, protectedMajors, {
    isCitationRequired: true,
    settleConflicts,
  });
};

// A judge redirect on a conflict sets a repair only a fix applies, and the
// default flow's fix round ran before the challenger: the run parks on it with
// the repair named for a person. An escalated specialist flow fixes it instead.
const parkOnRedirect = (context: FlowContext): void => {
  const redirected = confirmedFindings(context.state.findings).filter(
    (finding) =>
      finding.challenger === 'requirement-conflict' &&
      finding.direction !== undefined
  );
  const [first] = redirected;

  if (first === undefined) return;

  throw new AuditStop(
    'parked',
    `the judge redirected the ${first.severity} finding ${publicName(first)}, which the audit fixes only once: ${first.isSecurity ? 'the repair is recorded locally' : (first.direction ?? '').slice(0, VERDICT_TEXT_LIMIT)}`,
    redirected
  );
};

/** Runs the default audit after the brief; returns on clean and throws to stop. */
export const runDefaultFlow = async (
  context: FlowContext,
  steps: DefaultFlowSteps = defaultFlowSteps
): Promise<void> => {
  context.state.route = 'default';
  context.state.routeReason = 'one review, its fixes reviewed, one gate';
  logEvent(context, {kind: 'route', route: 'default'});

  // Its own step name: an escalated specialist flow runs its own `review`
  // step, whose call files would otherwise overwrite these.
  const {range, scope} = firstReviewRange(context, {isSpecialist: false});
  const {answer, weakTests} = await reviewWithTestJudge(
    context,
    async (reading) =>
      steps.runReview(
        reading,
        {label: 'Review', scope, step: 'first-review'},
        range
      )
  );
  const findings = [
    ...new Set([...answer, ...weakTests, ...openFixBreaks(context)]),
  ];

  context.state.reviewedHead = context.preAuditHead;
  // The fix runs before the challenger here, so an accepted conflict is
  // settled first or the fix would try to repair it.
  settleAcceptedConflicts(context.state.headAccepts ?? [], findings);
  await admitRequirementBreaks(context, findings);

  const open = findings.filter((finding) => finding.outcome === 'open');

  if (open.length > 0) {
    await fixRound({context, heldOut: [], steps}, 'review', open);
  }

  // The challenger runs in every mode, before the signal is read, so a
  // requirement conflict or interruption stops the run before any escalation.
  // Only an unattended run can escalate to a specialist flow that retries the
  // findings and can re-prove a discarded security test; an attended run
  // parks on it now rather than after the challenger's model calls, and
  // keeps that reason when the challenger would also have stopped it.
  if (!context.isUnattendedAutonomy) parkOnDiscardedTest(context);

  await challengeProtectedMajors(context, steps);
  await context.syncThreads?.();

  const signal = steps.specialistAuditSignal(context, findings);

  context.state.signalHead = gitText(context, 'rev-parse', 'HEAD');
  context.state.specialistAuditSignal = signal;
  logEvent(context, {kind: 'specialist-audit-signal', ...signal});

  if (signal.isFired && context.isUnattendedAutonomy) {
    await escalate(context, steps, signal.reasons);

    return;
  }

  context.state.routeReason =
    signal.isFired ?
      `specialist audit offered: ${signal.reasons.join('; ')}`
    : 'specialist audit not offered: no signal fired';

  parkOnRedirect(context);

  // Nothing in the default flow retries a fix, so each fix is checked at once.
  parkOnDiscardedTest(context);
  await steps.repairFinalGate(context, DEFAULT_FINAL_GATE_REPAIRS);
  parkOnDiscardedTest(context);
  await steps.runProseCheck(context, context.preAuditHead);
  parkOnDiscardedTest(context);
  await settleHead(context, steps);
  await steps.recordPreexisting(context, context.state.findings);
  settleLeftovers(context);
};
