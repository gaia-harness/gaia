/**
 * The specialist audit's order and its bound. Specialist route: review,
 * challengers, a fix, at most two fix reviews, then an independent judge for
 * any confirmed Critical or Major still standing; the PR review's confirmed
 * Critical and Major take one fix and one fix review. Light route: review,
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
import {confirmedFindings, publicName, publicStem} from './challenge.js';
import {firstSentence} from './comment-format.js';
import {parkOnDiscardedTest} from './discarded-test.js';
import {
  recordUnchangedSiblings,
  withoutReportedSiblings,
} from './fix-siblings.js';
import type {FixOutcome} from './fix.js';
import {flowSteps} from './flow-steps.js';
import type {FlowSteps} from './flow-steps.js';
import {settleConflicts} from './judge.js';
import {
  isProtectedCritical,
  parkOnLeftovers,
  parkProtectedCritical,
  settleLeftovers,
} from './leftover-settle.js';
import {authoredOpenMinors, deferByDriver} from './minor-rubric.js';
import type {RaisedIn} from './minor-rubric.js';
import {AuditStop} from './model.js';
import {foldReRaised, isKeptDeferred, parkedMinors} from './parked-minors.js';
import {proseBudget} from './prose-check.js';
import {isCarriedJudged} from './re-report.js';
import {firstReviewRange, fixReviewRange} from './scoped-review.js';
import {isSettledOutsideRun} from './signal.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, logEvent, PR_BODY_FILE} from './state.js';

/** Fix reviews after the round-1 review's fix. */
const MAXIMUM_FIX_REVIEWS = 2;

/** Prose loops whose commits get a fix review, per prose check. */
const MAXIMUM_PROSE_PASSES = 2;

const park = (reason: string, stopping: readonly Finding[] = []): AuditStop =>
  new AuditStop('parked', reason, stopping);

const openFindings = (findings: readonly Finding[]): Finding[] =>
  findings.filter((finding) => finding.outcome === 'open');

/** One flow's context, held-out findings and steps. */
export type Flow = {context: FlowContext; heldOut: Finding[]; steps: FlowSteps};

/** Runs one fix of `findings` and holds out the security tests it could not pass. */
export const fixAndHold = async (
  flow: Flow,
  label: string,
  findings: readonly Finding[]
): Promise<FixOutcome> => {
  const fix = await flow.steps.runFix(flow.context, label, findings);

  flow.heldOut.push(...fix.heldOut);

  return fix;
};

/**
 * One round's fix. In the full loop an authored Minor goes in its own fix after
 * the round's Critical and Major one, so an overrun of a Minor's scope budget
 * that does not separate abandons only the Minors' fix. When the first fix is
 * abandoned the bound stops on that abandon as it would with no Minors in the
 * round: the PR review's fix retries them, and one left at that fix parks.
 */
const fixRound = async (
  flow: Flow,
  label: string,
  findings: readonly Finding[]
): Promise<FixOutcome> => {
  const minors = authoredOpenMinors(flow.context, findings);
  const rest = findings.filter((finding) => !minors.includes(finding));

  if (minors.length === 0 || confirmedFindings(rest).length === 0) {
    return fixAndHold(flow, label, findings);
  }

  const first = await fixAndHold(flow, label, rest);

  if (first.abandoned !== undefined) return first;

  const second = await fixAndHold(flow, `${label}-minors`, minors);

  if (!first.isCommitted) return second;

  return second.isCommitted ?
      {
        ...second,
        before: first.before,
        heldOut: [...first.heldOut, ...second.heldOut],
      }
    : {...first, heldOut: [...first.heldOut, ...second.heldOut]};
};

// The findings no earlier run already judged worth fixing.
const unjudged = (
  context: FlowContext,
  findings: readonly Finding[]
): Finding[] =>
  findings.filter((finding) => !isCarriedJudged(context, finding));

// The findings this run may spend a fix or a ruling on.
const confirmedForRepair = (
  context: FlowContext,
  findings: readonly Finding[]
): Finding[] => confirmedFindings(withoutReportedSiblings(context, findings));

// Settles what needs no ruling before the challengers, so none rules on a
// sibling left alone or on a finding a person already accepted as over budget
// or as a requirement conflict.
const challenge = async (
  {context, steps}: Flow,
  findings: readonly Finding[]
): Promise<void> => {
  recordUnchangedSiblings(context, findings);
  settleAcceptedOverBudget(context.state.everyAccept ?? [], findings);
  settleAcceptedConflicts(context.state.headAccepts ?? [], findings);
  await steps.challengeFindings(context, findings, {settleConflicts});
};

// `found` adds to a review's findings the ones its re-reports reopened (that fix
// did not hold) or raised to Critical or Major. A reopened one that this run
// sent to a fix, or that an earlier run challenged and sent to a fix, is not
// challenged again, so
// only the new and the raised are; a Minor was never challenged, so a reopened
// one that is raised is too, as is a settled one the raise reopened.
const withReopened = async (
  context: FlowContext,
  review: () => Promise<Finding[]>
): Promise<{found: Finding[]; unchallenged: Finding[]}> => {
  const {findings} = context.state;
  const fixed = findings.filter((finding) => finding.outcome === 'fixed');
  const openMinors = openFindings(findings).filter(
    (finding) => !isCriticalOrMajor(finding)
  );
  const fixedMinors = fixed.filter((finding) => !isCriticalOrMajor(finding));
  const settled = findings.filter(
    (finding) => finding.outcome !== 'open' && finding.outcome !== 'fixed'
  );
  const added = await review();
  const unchallenged = [
    ...[...openMinors, ...openFindings(fixedMinors)].filter(isCriticalOrMajor),
    ...openFindings(settled),
    ...added,
  ];

  return {
    found: [...new Set([...openFindings(fixed), ...unchallenged])],
    unchallenged: unjudged(context, unchallenged),
  };
};

/** Reviews what `fix` committed and challenges what the review raised. */
export const reviewFix = async (
  flow: Flow,
  step: string,
  fix: FixOutcome
): Promise<Finding[]> => {
  const {range, scope} = fixReviewRange(flow.context, step, fix);
  const {found, unchallenged} = await withReopened(flow.context, async () =>
    flow.steps.runReview(
      flow.context,
      {label: 'Fix review', scope, step},
      range
    )
  );

  await challenge(flow, unchallenged);

  return found;
};

// A redirect buys one fix and one fix review; a confirmed Critical or Major
// after it parks, with no second judging. Its Minors are recorded, not fixed;
// in the full loop the authored ones are deferred, since no fix review is left
// to check their fix, and none is left after the last fix round either.
const followRedirect = async (
  flow: Flow,
  {approach, finding}: {approach: string; finding: Finding},
  raisedIn: RaisedIn
): Promise<void> => {
  const label = `judge-redirect-${publicStem(flow.context, finding)}`;

  finding.direction = approach;

  const fix = await fixAndHold(flow, label, [finding]);

  if (!fix.isCommitted) {
    throw park(
      `the judge's redirect for ${publicName(finding)} committed nothing`
    );
  }

  if (isProtectedCritical(finding)) parkProtectedCritical([finding]);

  const found = await reviewFix(flow, `${label}-fix-review`, fix);

  deferByDriver(
    flow.context,
    authoredOpenMinors(flow.context, found),
    raisedIn
  );

  // A re-report that reopens `finding` puts it in `found` too.
  const standing = confirmedFindings([...new Set([...found, finding])]);
  const [stands] = standing;

  if (stands !== undefined) {
    throw park(
      `a confirmed ${stands.severity} stands after the judge's redirect: ${publicName(stands)}`,
      standing
    );
  }
};

// Every confirmed Critical or Major left at the cap goes to the judge, who
// can refute it with evidence, redirect the repair once, or park; never
// accept it. `raisedIn` places a redirect's fix review in the loop.
const judgeStanding = async (
  flow: Flow,
  why: string,
  raisedIn: RaisedIn
): Promise<void> => {
  const {context, heldOut, steps} = flow;
  const candidates = [...new Set([...context.state.findings, ...heldOut])];

  heldOut.length = 0;
  parkProtectedCritical(candidates.filter(isProtectedCritical));

  const standing = confirmedForRepair(context, candidates);

  for (const finding of standing) {
    // A redirect edits the tree the next ruling reads, and an earlier
    // redirect may already have settled this finding.
    if (finding.outcome === 'open') {
      // eslint-disable-next-line no-await-in-loop -- each ruling reads the tree the previous redirect left
      const ruling = await steps.judgeFinding(context, finding, why);

      if (ruling.decision === 'park') {
        // Published; a security finding's reasoning describes the open hole.
        throw park(
          finding.isSecurity ?
            'the judge parked a security finding (reasoning recorded locally)'
          : `the judge parked ${finding.id}: ${ruling.reasoning}`.slice(0, 300),
          [finding]
        );
      }

      if (ruling.decision === 'refute') {
        finding.outcome = 'refuted';
        const reason = firstSentence(ruling.reasoning);

        finding.refutation = {by: 'Judge', reason};
      } else {
        // eslint-disable-next-line no-await-in-loop -- a redirect's fix and review must finish before the next ruling
        await followRedirect(
          flow,
          {approach: ruling.approach, finding},
          raisedIn
        );
      }
    }
  }

  // The redirects above are the last retry of anything this bound fixed.
  parkOnDiscardedTest(context);
};

type Bound = {label: string; maximumFixReviews: number};

// One fix review of `fix`: the next fix when the bound goes on, undefined
// when it stops. In the full loop the authored Minors it raises ride the next
// fix too, and the last allowed fix review defers them.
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
  // ones, even when this review raised nothing. None outside the full loop.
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
// reviews. Minors are recorded, never fixed (`runFix`), except the full loop's
// authored ones.
const boundedFix = async (
  flow: Flow,
  findings: readonly Finding[],
  bound: Bound
): Promise<void> => {
  const {label, maximumFixReviews} = bound;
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
    flow,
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
 * Minors, polish and PR-body findings are recorded, never fixed, except that
 * the full loop fixes its authored Minors with them, with any an earlier fix
 * left open, and with the `carried` ones an earlier run at this head left
 * unfixed.
 */
export const prReviewPath = async (
  flow: Flow,
  carried: readonly Finding[] = []
): Promise<void> => {
  const {context, steps} = flow;
  const reviewed = await withReopened(context, async () =>
    steps.runPrReview(context)
  );
  const folded = foldReRaised(context, reviewed.found, carried);
  const isKept = (finding: Finding): boolean => !folded.has(finding);
  const found = reviewed.found.filter(isKept);
  const unchallenged = reviewed.unchallenged.filter(isKept);

  context.state.findings = context.state.findings.filter(isKept);

  for (const finding of found.filter((entry) => entry.file === PR_BODY_FILE)) {
    finding.outcome = 'recorded';
  }

  await challenge(flow, openFindings(unchallenged));

  const minors = authoredOpenMinors(context, [
    ...new Set([...found, ...carried, ...context.state.findings]),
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

  // Settled here, so none forces the switch and the unchallenged fix leaves
  // alone what a person accepted.
  recordUnchangedSiblings(context, findings);
  settleAcceptedOverBudget(context.state.everyAccept ?? [], findings);
  settleAcceptedByDesign(settlingAccepts(context.state), findings);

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
  // A full loop's park leaves deferred findings, tracked work this run keeps.
  context.state.findings.push(
    ...parkedMinors(context).filter(
      isKeptDeferred(context.state.everyAccept ?? [])
    )
  );

  await prReviewPath(flow);
  await finishFlow(flow);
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
  const findings = await steps.runReview(
    context,
    {label: 'Review', scope, step: 'review'},
    range
  );

  context.state.reviewedHead = context.preAuditHead;

  const isLightDone =
    routed.route === 'light' && (await lightRoute(flow, findings));

  if (!isLightDone) {
    await specialistRounds(flow, findings);
  }

  await finishFlow(flow);
};
