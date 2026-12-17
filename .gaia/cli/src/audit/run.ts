/**
 * The specialist audit's order and its bound. Specialist route: review,
 * challengers, a fix, at most two fix reviews, then an independent judge for
 * any confirmed Critical or Major still standing; the PR review's confirmed
 * Critical and Major, and the Minors on the pull request's own lines, take one
 * fix round and one fix review. Light route: review,
 * one fix, no challengers, unless the review raises a Critical or Major
 * other than an accepted one or a recorded sibling, which switches to the
 * specialist route. Both then run the final gate, one worthiness pass and the
 * CI wait, and a prose fix's commit takes one fix review, whose own commits are
 * prose-checked in turn out of the same prose checks, a pass left one check
 * getting a second so its fix is reread. The flow returns on clean and throws
 * `AuditStop` to park; nothing else in it can add a round.
 */
import {
  settleAcceptedByDesign,
  settleAcceptedConflicts,
  settleAcceptedOverBudget,
  settlingAccepts,
} from './accept-settle.js';
import {confirmedFindings} from './challenge.js';
import {isRetryPending, parkOnDiscardedTest} from './discarded-test.js';
import {
  recordUnchangedSiblings,
  withoutReportedSiblings,
} from './fix-siblings.js';
import type {FixOutcome} from './fix.js';
import {flowSteps} from './flow-steps.js';
import type {FlowSteps} from './flow-steps.js';
import {parkOnLeftovers, settleLeftovers} from './leftover-settle.js';
import {authoredOpenMinors, deferByDriver} from './minor-rubric.js';
import {
  parkedDescriptionFindings,
  parkedLeftovers,
  parkedStanding,
  restoreLeftovers,
} from './parked-minors.js';
import {proseBudget} from './prose-check.js';
import {dropReRaised, foldTriedMinors} from './re-raised-minors.js';
import {
  challenge,
  confirmedForRepair,
  fixAndHold,
  fixRound,
  judgeStanding,
  openFindings,
  park,
  reviewFix,
  unjudged,
  withReopened,
} from './run-repair.js';
import type {Flow} from './run-repair.js';
import {firstReviewRange} from './scoped-review.js';
import {isSettledOutsideRun} from './signal.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, logEvent, PR_BODY_FILE} from './state.js';

/** Fix reviews after the round-1 review's fix. */
const MAXIMUM_FIX_REVIEWS = 2;

/** Prose loops whose commits get a fix review, per prose check. */
const MAXIMUM_PROSE_PASSES = 2;

type Bound = {
  /** The PR review's fix round follows this bound, so it may retry a Minor. */
  isFollowedByPrReview?: boolean;
  label: string;
  maximumFixReviews: number;
};

// One fix review of `fix`: the next fix when the bound goes on, undefined
// when it stops. The authored Minors it raises ride the next fix too; those the
// last allowed fix review raises are left, and the full loop defers them.
const fixReview = async (
  flow: Flow,
  {label, maximumFixReviews}: Bound,
  {fix, review}: {fix: FixOutcome; review: number}
): Promise<FixOutcome | undefined> => {
  const {context} = flow;
  const step =
    maximumFixReviews === 1 ? `${label}-fix-review` : `fix-review-${review}`;
  const found = await reviewFix(flow, step, fix);
  const major = confirmedForRepair(context, found);
  const minors = authoredOpenMinors(context, found);

  if (review === maximumFixReviews) {
    deferByDriver(context, minors, 'last-fix-review');

    return undefined;
  }

  // An authored Minor an earlier fix left open (no fixer entry, dropped as
  // chained, or a claimed fix the tree does not show) is retried with the new
  // ones, even when this review raised nothing.
  const leftOpen = authoredOpenMinors(context, context.state.findings);

  if (major.length === 0 && minors.length === 0 && leftOpen.length === 0) {
    return undefined;
  }

  return fixRound(flow, step, [
    ...new Set([
      ...confirmedForRepair(context, context.state.findings),
      ...leftOpen,
      ...minors,
    ]),
  ]);
};

// One review's findings through a fix and at most `maximumFixReviews` fix
// reviews. Only a Minor on the pull request's own lines is fixed (`runFix`).
const boundedFix = async (
  flow: Flow,
  findings: readonly Finding[],
  bound: Bound
): Promise<void> => {
  const {isFollowedByPrReview, label, maximumFixReviews} = bound;
  let fix: FixOutcome | undefined = await fixRound(
    flow,
    label,
    openFindings(withoutReportedSiblings(flow.context, findings))
  );
  let review = 1;

  while (fix?.isCommitted === true && review <= maximumFixReviews) {
    // eslint-disable-next-line no-await-in-loop -- each fix review reads the commit the previous fix made
    fix = await fixReview(flow, bound, {fix, review});
    review += 1;
  }

  await judgeStanding(
    {
      ...flow,
      isParkHeld: isFollowedByPrReview === true && isRetryPending(flow.context),
    },
    `${label}: still standing after ${maximumFixReviews} fix review${maximumFixReviews === 1 ? '' : 's'}`,
    'last-fix-review'
  );
};

/** One fix review of `fix`, after the last fix round, then the judge for what still stands. */
export const reviewOnce = async (
  flow: Flow,
  label: string,
  fix: FixOutcome
): Promise<void> => {
  if (!fix.isCommitted) {
    parkOnDiscardedTest(flow.context);

    return;
  }

  await reviewFix(flow, `${label}-fix-review`, fix);
  await judgeStanding(
    flow,
    `${label}: still standing after its fix review`,
    'after-last-round'
  );
};

/**
 * PR-review Critical and Major take the fix path with one fix review; its
 * polish, PR-body findings and Minors off the pull request's own lines are
 * recorded, never fixed. Its authored Minors are fixed too, with any an earlier
 * fix left open (`authoredOpenMinors`) and the `carried` ones a parked run at
 * this head left unfixed.
 */
export const prReviewPath = async (
  flow: Flow,
  carried: readonly Finding[] = []
): Promise<void> => {
  const {context, steps} = flow;
  const reviewed = await withReopened(context, async () =>
    steps.runPrReview(context)
  );

  // Before the fold, which keeps the carried entry over a raise left unfixed.
  recordUnchangedSiblings(context, reviewed.unchallenged);

  const isKept = dropReRaised(context, reviewed.found, carried);
  const found = reviewed.found.filter(isKept);
  const unchallenged = reviewed.unchallenged.filter(isKept);

  for (const finding of found.filter((entry) => entry.file === PR_BODY_FILE)) {
    finding.outcome = 'recorded';
  }

  await challenge(flow, openFindings(unchallenged));

  const minors = authoredOpenMinors(context, [
    ...new Set([
      ...found,
      ...carried.filter(isKept),
      ...context.state.findings,
    ]),
  ]);

  for (const finding of openFindings(found)) {
    if (!isCriticalOrMajor(finding) && !minors.includes(finding)) {
      finding.outcome = 'recorded';
    }
  }

  const major = confirmedFindings(found);

  if (major.length > 0 || minors.length > 0) {
    await boundedFix(flow, [...major, ...minors], {
      label: 'pr-review',
      maximumFixReviews: 1,
    });
  }
};

// A light review that raises a Critical or Major, other than an accepted one
// (a requirement conflict's accept counts only on its own head) or a recorded
// sibling, switches to the specialist route with the same findings.
const lightRoute = async (
  flow: Flow,
  findings: readonly Finding[]
): Promise<boolean> => {
  const {context} = flow;
  const accepts = settlingAccepts(context.state);

  // Settled here, so none forces the switch and the unchallenged fix leaves
  // alone what a person accepted.
  recordUnchangedSiblings(context, findings);
  settleAcceptedOverBudget(accepts, findings);
  settleAcceptedByDesign(accepts, findings);

  if (
    findings.some(
      (finding) =>
        isCriticalOrMajor(finding) && !isSettledOutsideRun(context, finding)
    )
  ) {
    context.state.route = 'specialist';
    context.state.routeReason = `${context.state.routeReason}; switched to specialist: the light review raised a Critical or Major`;
    logEvent(context, {kind: 'route-switched'});

    return false;
  }

  await fixAndHold(flow, 'review', openFindings(findings));
  await judgeStanding(
    flow,
    'a security test still failing after its fix',
    'last-fix-review'
  );

  return true;
};

/**
 * The prose check from `since`. A prose fixer is a full write-shaped fixer,
 * so in this flow what it commits gets a fix review like any other fix. That
 * review's redirects commit too, so the check runs again from the head it
 * last read until it commits nothing, every pass spending the same checks.
 */
export const proseCheck = async (
  flow: Flow,
  label: string,
  since: string
): Promise<void> => {
  const context = {...flow.context, proseBudget: proseBudget()};
  let from = since;

  for (let pass = 1; ; pass += 1) {
    // A run handed only one check could fix and never reread, so it gets a
    // second: no prose a fixer wrote ships unchecked.
    context.proseBudget.checksLeft += Number(
      context.proseBudget.checksLeft === 1
    );
    // eslint-disable-next-line no-await-in-loop -- each pass reads what the one before it committed
    const fix = await flow.steps.runProseCheck(context, from);

    if (fix === undefined) return;

    if (pass > MAXIMUM_PROSE_PASSES) {
      throw park(
        `the prose check was still fixing after ${MAXIMUM_PROSE_PASSES} reviewed passes`
      );
    }

    // eslint-disable-next-line no-await-in-loop -- the next pass starts after this review's commits
    await reviewOnce(flow, pass === 1 ? label : `${label}-${pass}`, fix);
    from = fix.after;
  }
};

/** The CI wait, with one reviewed fix of new failures; a run that will park parks before it. */
export const ciPath = async (flow: Flow): Promise<void> => {
  const {context, steps} = flow;

  parkOnLeftovers(context);

  const first = await steps.waitForCi(context);

  if (first.kind === 'green') return;

  const fix = await fixAndHold(flow, 'ci', first.findings);

  await reviewOnce(flow, 'ci', fix);
  await proseCheck(flow, 'ci-prose', fix.before);

  const second = await steps.waitForCi(context);

  if (second.kind === 'new-failures') {
    throw park(`CI red: ${second.findings[0]?.summary ?? 'a required check'}`);
  }
};

/** The final gate, the prose check, the oracles, worthiness and CI. */
export const finishFlow = async (flow: Flow): Promise<void> => {
  const {context, steps} = flow;

  await reviewOnce(flow, 'final-gate', await steps.repairFinalGate(context));
  await proseCheck(flow, 'prose', context.preAuditHead);
  await steps.runOracles(context);
  await steps.runWorthiness(context);
  await ciPath(flow);
  settleLeftovers(context);
};

/**
 * The rerun after a person accepted every finding of a park that cut the flow
 * short: the PR review over the whole pull request and everything after it,
 * whichever flow parked, since either may have stopped before its final gate.
 */
export const runStagesAfterAcceptedPark = async (
  context: FlowContext,
  steps: FlowSteps = flowSteps
): Promise<void> => {
  const flow: Flow = {context, heldOut: [], steps};

  context.state.route = 'specialist';
  context.state.routeReason =
    'a person accepted every finding the last park stopped on; the stages it cut short run now';
  logEvent(context, {kind: 'route', route: 'specialist'});
  const {state} = context;
  const carried = parkedStanding(context);
  const described = parkedDescriptionFindings(context);

  // Held from the start, so no finding this run raises takes the id of one.
  state.findings.push(...carried, ...described);

  try {
    await prReviewPath(flow, carried);
    await finishFlow(flow);
  } finally {
    // No stage reliably raises the parked run's other leftovers again, so they
    // come from its record. A stopped run's record feeds the next run too.
    restoreLeftovers(state, parkedLeftovers(context));

    // One entry for a description finding this run raised again.
    state.findings = state.findings.filter(
      (finding) =>
        !described.includes(finding) ||
        !state.findings.some(
          (raised) =>
            !described.includes(raised) &&
            raised.file === PR_BODY_FILE &&
            raised.summary === finding.summary
        )
    );
  }
};

/** The specialist route after its first review: the challengers, the bounded fix and the PR review. */
export const specialistRounds = async (
  flow: Flow,
  findings: readonly Finding[]
): Promise<void> => {
  const {context} = flow;

  // A carried finding skips the challengers, not the fix.
  settleAcceptedConflicts(context.state.headAccepts ?? [], findings);
  await challenge(flow, unjudged(context, findings));
  await boundedFix(flow, findings, {
    isFollowedByPrReview: true,
    label: 'review',
    maximumFixReviews: MAXIMUM_FIX_REVIEWS,
  });
  await prReviewPath(flow);
};

/** Runs the audit after the brief: route, the bounded review and fix, the gates, CI. */
export const runFlow = async (
  context: FlowContext,
  steps: FlowSteps = flowSteps
): Promise<void> => {
  const flow: Flow = {context, heldOut: [], steps};
  const routed = steps.routeAudit(context);

  context.state.route = routed.route;
  context.state.routeReason = routed.reason;
  logEvent(context, {kind: 'route', ...routed});

  const {range, scope} = firstReviewRange(context, {isSpecialist: true});
  const findings = foldTriedMinors(
    context,
    await steps.runReview(
      context,
      {label: 'Review', scope, step: 'review'},
      range
    )
  );

  context.state.reviewedHead = context.preAuditHead;

  const isLightDone =
    routed.route === 'light' && (await lightRoute(flow, findings));

  if (!isLightDone) {
    // A default audit that escalated can leave an authored Minor open, which
    // this review may have raised again: one fix takes both entries.
    const untried = authoredOpenMinors(context, context.state.findings);

    await specialistRounds(flow, [...new Set([...findings, ...untried])]);
  }

  await finishFlow(flow);
};
