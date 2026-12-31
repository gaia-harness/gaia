/**
 * The specialist audit's order and its bound. Specialist route: the first
 * review and the PR review side by side, challengers, a fix of what both found,
 * at most two fix reviews, then an independent judge for any confirmed Critical
 * or Major still standing; the Minors a fix takes that are
 * still open take one last fix round and one fix review. Light route: review,
 * one fix with its review and at most one repair (`own-fix-review.ts`), no
 * challengers, unless the review raises a Critical or Major
 * other than an accepted one or a recorded sibling, which switches to the
 * specialist route. Both then run the final gate, the last worthiness pass and the
 * CI wait; the light route's bound holds through them (`Flow.ownFixReviews`),
 * except that a red required check still gets its reviewed fixes (`ciPath`).
 * When the run checks wording (`isWordingChecked`), a prose fix's commit goes to
 * `reviewOnce`, and what its review commits is prose-checked in turn out of the
 * same prose checks, a pass left one check getting a second so its fix is
 * reread. In the specialist route a full test
 * suite still failing after those rounds gets one repair with one fix review
 * (`settleSuite`); when that repair lands after the final gate, the gate runs
 * again, with one fix review of what it repairs (`reviewOnce`). The flow returns
 * on clean and throws `AuditStop` to park.
 */
import {
  settleAcceptedByDesign,
  settleAcceptedOverBudget,
  settlingAccepts,
} from './accept-settle.js';
import {AuditStop, unfinishedPark} from './audit-stop.js';
import {firstReviews, reviewOnce, specialistRounds} from './bounded-rounds.js';
import type {FirstFindings} from './bounded-rounds.js';
import {openFixBreaks} from './carried-breaks.js';
import {MAXIMUM_CI_FIXES} from './ci-verdict.js';
import {describedReview} from './description-review.js';
import {checkingWording} from './false-wording.js';
import {excludeUntracked} from './fix-exclude.js';
import {runOwedPlaywright} from './fix-final-gate.js';
import {recordUnchangedSiblings} from './fix-siblings.js';
import {flowSteps} from './flow-steps.js';
import type {FlowSteps} from './flow-steps.js';
import {judgeStanding} from './judge-standing.js';
import {
  parkOnFixBreaks,
  parkOnLeftovers,
  parkOnStanding,
  settleLeftovers,
} from './leftover-settle.js';
import {authoredOpenMinors} from './minor-rubric.js';
import {
  isRedirectLeft,
  reviewOwnFixes,
  startOwnFixReviews,
} from './own-fix-review.js';
import {proseBudget} from './prose-check.js';
import {foldTriedMinors} from './re-raised-minors.js';
import {admitRequirementBreaks} from './requirement-admit.js';
import {
  fixAndHold,
  openFindings,
  park,
  unjudged,
  withReopened,
} from './run-repair.js';
import type {Flow} from './run-repair.js';
import {firstReviewRange} from './scoped-review.js';
import {isSettledOutsideRun} from './signal.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, logEvent} from './state.js';
import {gitText} from './step-helpers.js';
import {newSuiteState} from './suite.js';
import {reviewWithTestJudge} from './test-judge.js';
import {unreadTestFindings} from './unread-tests.js';

/** Prose loops whose commits get a fix review, per prose check. */
const MAXIMUM_PROSE_PASSES = 2;

// The light route's first fix, and one repair of what its review found.
const lightFixes = async (
  flow: Flow,
  findings: readonly Finding[]
): Promise<void> => {
  const {context, steps} = flow;
  const reviews = startOwnFixReviews(context.preAuditHead);

  flow.ownFixReviews = reviews;

  const fix = async (
    label: string,
    targets: readonly Finding[]
  ): Promise<Finding[]> => {
    await fixAndHold(flow, label, openFindings(targets));
    // Before the judge: a blocking break left here parks the run whatever the ruling.
    parkOnFixBreaks(context);
    await judgeStanding(
      {...flow, isSecurityTestsOnly: label === 'fix-review'},
      'a security test still failing after its fix'
    );

    return reviewOwnFixes(flow, reviews);
  };
  const toRepair = await fix('review', findings);

  if (toRepair.length === 0) return;

  // A redirect of the first fix was the one repair.
  if (reviews.isRepairSpent !== true) {
    reviews.isRepairSpent = true;
    await fix('fix-review', toRepair);
  }

  parkOnFixBreaks(context);
  // When something still stands, the run's end is decided: it parks here, since
  // the final gate and the later stages would gain nothing.
  await steps.recordPreexisting(context, context.state.findings);
  parkOnStanding(context);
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

  await admitRequirementBreaks(context, findings);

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

  await lightFixes(flow, findings);

  return true;
};

/**
 * The prose check from `since`. A prose fixer is a full write-shaped fixer,
 * so what it commits goes to a fix review as any other fix does (`reviewOnce`).
 * That review's redirects commit too, so the check runs again from the head it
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
      throw unfinishedPark(
        `the prose check was still fixing after ${MAXIMUM_PROSE_PASSES} reviewed passes`
      );
    }

    // eslint-disable-next-line no-await-in-loop -- the next pass starts after this review's commits
    await reviewOnce(flow, pass === 1 ? label : `${label}-${pass}`, fix);
    from = fix.after;
  }
};

// Whether the light route's one repair is taken or its reviews are spent.
const isBoundSpent = ({ownFixReviews}: Flow): boolean =>
  ownFixReviews !== undefined && !isRedirectLeft(ownFixReviews);

// The review of a CI fix can park before CI is read again, on a reason that says
// nothing of the check, so the check is added to it. A red check blocks the
// merge, so the park is no longer only an unfinished one.
const namingCheck = async (
  summary: string,
  review: () => Promise<void>
): Promise<void> => {
  try {
    await review();
  } catch (error) {
    if (error instanceof AuditStop && error.verdict === 'parked') {
      error.message = `${error.message}; CI red: ${summary}`;
      Object.assign(error, {isUnfinishedOnly: false});
    }

    throw error;
  }
};

/**
 * The CI wait, with up to `MAXIMUM_CI_FIXES` reviewed fixes of a required check
 * red on a commit the audit pushed, whatever the light route has spent; a run
 * that will park parks before it.
 */
export const ciPath = async (flow: Flow): Promise<void> => {
  const {context, ownFixReviews, steps} = flow;
  const ciFixes = {isLaterRound: false, isRedPushed: false, spent: 0};
  const ciFlow: Flow = {...flow, ciFixes};

  await steps.recordPreexisting(context, context.state.findings);
  parkOnLeftovers(context);
  // No repair is left to take one here, and every stage but the wait has run.
  parkOnFixBreaks(context, {isEveryStageRun: true});

  let waited = await steps.waitForCi(context);

  let round = 0;

  while (ciFixes.spent < MAXIMUM_CI_FIXES && waited.kind === 'new-failures') {
    round += 1;

    const label = round === 1 ? 'ci' : `ci-${round}`;
    const summary = waited.findings[0]?.summary ?? 'a required check';

    ciFixes.isRedPushed =
      gitText(context, 'rev-parse', 'HEAD') !== context.preAuditHead;
    ciFixes.spent += Number(ciFixes.isRedPushed);
    ciFixes.isLaterRound = round > 1;

    /* eslint-disable no-await-in-loop -- each fix reads what CI said of the one before it */
    const fix = await fixAndHold(ciFlow, label, waited.findings);

    if (ownFixReviews !== undefined) ownFixReviews.isCiFixNext = true;

    await namingCheck(summary, async () => {
      await reviewOnce(ciFlow, label, fix);
      delete ownFixReviews?.isCiFixNext;
      await proseCheck(ciFlow, `${label}-prose`, fix.before);
    });

    // The pass before the wait has not seen a test that fix changed.
    if (fix.isCommitted) {
      await steps.runWorthiness(context, {isAfterLaterFix: true});
    }

    // No later CI fix takes a break this one made, so the run would park anyway.
    parkOnFixBreaks(context, {
      also: `CI red: ${summary}`,
      isEveryStageRun: true,
    });

    // CI has said all it will of a commit no fix moved.
    if (gitText(context, 'rev-parse', 'HEAD') === fix.before) break;

    waited = await steps.waitForCi(context);
    /* eslint-enable no-await-in-loop */
  }

  if (waited.kind === 'new-failures') {
    throw park(`CI red: ${waited.findings[0]?.summary ?? 'a required check'}`);
  }

  await runOwedPlaywright(context);
};

/** The final gate, the prose check, the oracles, worthiness and CI. */
export const finishFlow = async (flow: Flow): Promise<void> => {
  const {context, ownFixReviews, steps} = flow;
  const plan = context.state.tier;
  // Only the rerun after an accepted park that came before the wording check
  // gets here with a prose plan.
  const isWordingOwed = plan?.tier === 'prose';
  const since = isWordingOwed ? plan.ancestor : context.preAuditHead;

  // The light route has one repair to give the gate, and none once its bound is
  // spent, when a failing gate parks.
  const lightRepairs = ownFixReviews === undefined ? undefined : 1;
  const gateRepairs = isBoundSpent(flow) ? 0 : lightRepairs;

  await reviewOnce(
    flow,
    'final-gate',
    await steps.repairFinalGate(context, gateRepairs)
  );
  await checkingWording(context, async () => proseCheck(flow, 'prose', since));
  if (isWordingOwed) context.state.reviewedHead = context.preAuditHead;
  await steps.runOracles(context);
  await steps.runWorthiness(context);
  await checkingWording(context, async () => ciPath(flow));
  await steps.recordPreexisting(context, context.state.findings);
  settleLeftovers(context);
};

// The light route's one review. Undefined once the route is done; the findings
// the specialist rounds go on with when it switched, the PR review's among them.
const lightReview = async (flow: Flow): Promise<FirstFindings | undefined> => {
  const {context, steps} = flow;
  const {range, scope} = firstReviewRange(context, {isSpecialist: true});
  const answer = await reviewWithTestJudge(context, async (reading) =>
    steps.runReview(
      reading,
      {...describedReview(context), label: 'Review', scope, step: 'review'},
      range
    )
  );
  const findings = [
    ...new Set([
      ...foldTriedMinors(context, answer),
      ...unreadTestFindings(context),
      ...openFixBreaks(context),
    ]),
  ];

  context.state.reviewedHead = context.preAuditHead;

  if (await lightRoute(flow, findings)) return undefined;

  // The PR review's guard refuses untracked files, and no fix has hidden them yet.
  excludeUntracked(context);

  const reviewed = await withReopened(context, async () =>
    steps.runPrReview(context)
  );

  return {
    found: [...new Set([...findings, ...reviewed.found])],
    prReview: reviewed.found,
    unchallenged: [
      ...new Set([...unjudged(context, findings), ...reviewed.unchallenged]),
    ],
  };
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

  // A default audit that escalated has set this to what its own review read. The
  // record now names the specialist route, so kept through a stop it would let a
  // later run narrow from a specialist review that never finished.
  context.state.reviewedHead = undefined;

  const first =
    routed.route === 'light' ?
      await lightReview(flow)
    : await firstReviews(flow);

  if (first === undefined) {
    await finishFlow(flow);

    return;
  }

  // The light route, done by now, runs its suite before the commit instead.
  const specialist: Flow = {
    ...flow,
    context: {...context, suite: newSuiteState()},
  };
  // A default audit that escalated can leave an authored Minor open, which
  // these reviews may have raised again: one fix takes both entries.
  const untried = authoredOpenMinors(context, context.state.findings);

  await specialistRounds(specialist, {
    ...first,
    found: [...new Set([...first.found, ...untried])],
  });
  await finishFlow(specialist);
};
