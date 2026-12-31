/**
 * The follow-up check `follow-up.ts` planned: the final gate steps the changes
 * since the clean run need, one review of the branch's own new changes when it
 * is of the `review` kind, the CI wait and the worthiness pass. It fixes
 * nothing: a failing gate step, a red required check, and a Critical, Major or
 * security finding hand the run to the audit `tier.ts` plans. A Minor is listed.
 */
import {waitForCi} from './ci.js';
import {runOwedPlaywright} from './fix-final-gate.js';
import {openFollowUpFindings} from './follow-up-findings.js';
import {ownChangesSince, whyCatchUpUnseen} from './follow-up.js';
import type {FollowUp} from './follow-up.js';
import {
  changedPaths,
  forgetPassedHead,
  isGateAffecting,
  startFromPassedHead,
} from './gate-changes.js';
import {runGate} from './gate.js';
import {settleLeftovers} from './leftover-settle.js';
import {changedPaths as changedInRange} from './path-classes.js';
import {settleStandingPriors} from './prose-tier.js';
import {admitRequirementBreaks} from './requirement-admit.js';
import {runReview} from './run-review.js';
import {isFlagged} from './run-security.js';
import {firstReviewRange} from './scoped-review.js';
import {specialistAuditSignal} from './signal.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, logEvent} from './state.js';
import {gitText} from './step-helpers.js';
import {fullAuditNeeds, whyRerunNeedsFullAudit} from './tier-paths.js';
import {seedFields, widenedPlan} from './tier.js';
import type {NarrowPlan, TierPlan} from './tier.js';
import {runWorthiness} from './worthiness-pass.js';
import {carryLeftovers} from './worthiness-recorded.js';

/** The steps the follow-up check orders; vitest swaps in fakes. */
export type FollowUpSteps = {
  admitRequirementBreaks: typeof admitRequirementBreaks;
  runGate: typeof runGate;
  runOwedPlaywright: typeof runOwedPlaywright;
  runReview: typeof runReview;
  runWorthiness: typeof runWorthiness;
  specialistAuditSignal: typeof specialistAuditSignal;
  waitForCi: typeof waitForCi;
};

const followUpSteps: FollowUpSteps = {
  admitRequirementBreaks,
  runGate,
  runOwedPlaywright,
  runReview,
  runWorthiness,
  specialistAuditSignal,
  waitForCi,
};

/** The plan the run, its record and its summary take. */
export const followUpPlan = (
  context: FlowContext,
  {cleanHead, kind, paths, reviewFrom, seed}: FollowUp
): NarrowPlan => {
  const since = cleanHead.slice(0, 9);
  const plan: Omit<NarrowPlan, 'reason' | 'tier'> = {
    ancestor: cleanHead,
    paths,
    ...seedFields(context, seed),
  };

  if (kind === 'review') {
    return {
      ...plan,
      reason: `own changes since clean ${since}`,
      reviewFrom,
      tier: 'delta',
    };
  }

  // No brief was built, so the description was not read to compare it.
  delete plan.isDescriptionChanged;

  return {
    ...plan,
    reason: `nothing to review since clean ${since}`,
    tier: 'settled',
  };
};

// Why the final gate fails; undefined when it passes, or when nothing the
// branch changes can affect it.
const whyGateFails = async (
  context: FlowContext,
  steps: FollowUpSteps,
  cleanHead: string
): Promise<string | undefined> => {
  // Asked before the pass is recorded: after it, what the base branch brought in
  // would count for a branch that changes nothing of the web app.
  if (!isGateAffecting(context, 'final', changedPaths(context, 'final'))) {
    return undefined;
  }

  startFromPassedHead(context, cleanHead);

  const {failedStep, isPassing} = await steps.runGate(
    context,
    'final',
    'follow-up'
  );

  return isPassing ? undefined : (
      `the final gate fails at its ${failedStep ?? 'unknown'} step`
    );
};

// What the check raised, or brought in from the seed, that is more than a
// Minor. Every outcome counts, since a re-report can raise a carried finding and
// leave it recorded.
const seriousFindings = ({state}: FlowContext): Finding[] =>
  state.findings.filter(
    (finding) =>
      finding.source !== 'ci' &&
      (isCriticalOrMajor(finding) || finding.isSecurity || isFlagged(finding))
  );

// Why the review of the new changes needs the normal rerun, if it does.
const whyReviewStops = async (
  context: FlowContext,
  steps: FollowUpSteps
): Promise<string | undefined> => {
  const {range, scope} = firstReviewRange(context, {isSpecialist: false});

  // The scope could not be read, so it would read the whole branch.
  if (context.state.tier?.tier !== 'delta') {
    return 'the new changes could not be scoped';
  }

  // Its own step name: a rerun's first review would overwrite its call files.
  const findings = await steps.runReview(
    context,
    {label: 'Review', scope, step: 'follow-up-review'},
    range
  );

  if (seriousFindings(context).length > 0) {
    return 'the review found more than Minors';
  }

  // Before the row is published: no unchecked claim may be.
  await steps.admitRequirementBreaks(context, findings);

  return undefined;
};

// Why the check cannot settle the run; undefined when it did.
const whyNotSettled = async (
  context: FlowContext,
  steps: FollowUpSteps,
  {cleanHead, kind, seed}: FollowUp
): Promise<string | undefined> => {
  const {state} = context;
  const gate = await whyGateFails(context, steps, cleanHead);

  if (gate !== undefined) return gate;

  if (kind === 'review') {
    const review = await whyReviewStops(context, steps);

    if (review !== undefined) return review;
  }

  // Still the seed's: a later rerun reads everything since the last ordinary
  // review.
  state.reviewedHead = seed.reviewed_head;

  const ci = await steps.waitForCi(context);

  if (ci.kind === 'new-failures') return 'a required check is red';

  await steps.runOwedPlaywright(context);
  await steps.runWorthiness(context);

  if (kind === 'review') {
    state.signalHead = gitText(context, 'rev-parse', 'HEAD');
    state.specialistAuditSignal = steps.specialistAuditSignal(
      context,
      state.findings
    );
  }

  settleLeftovers(context);

  if (kind === 'settled') {
    settleStandingPriors(context, seed.findings ?? []);
  }

  return undefined;
};

/**
 * Runs the check over a state whose tier is `followUpPlan`. True when it settled
 * the run; false hands the run on with no plan, and with what the check found
 * still open. Any other stop is thrown.
 */
export const settleByFollowUp = async (
  context: FlowContext,
  followUp: FollowUp,
  steps: FollowUpSteps = followUpSteps
): Promise<boolean> => {
  const {state} = context;
  const {kind, seed} = followUp;
  const {earlierLeftovers, tier} = state;
  const route = kind === 'settled' ? seed.route : 'default';

  state.route = route;
  state.routeReason = tier?.reason ?? '';
  logEvent(context, {kind: 'route', route});
  carryLeftovers(state, seed.leftovers ?? []);

  const reason = await whyNotSettled(context, steps, followUp);

  if (reason === undefined) return true;

  logEvent(context, {kind: 'follow-up-refused', reason});
  forgetPassedHead(context);
  state.earlierLeftovers = earlierLeftovers;
  state.reviewedHead = undefined;
  state.tier = undefined;

  return false;
};

// `plan`, also diffing from git's own merge after a catch-up, so a file a commit
// put back is reviewed too. The diff from the ancestor stays: only it shows what
// the base branch brought into a file the branch changes.
const fromOwnMerge = (context: FlowContext, plan: NarrowPlan): TierPlan => {
  const own = ownChangesSince(context, plan.ancestor);

  if (own === undefined) {
    return widenedPlan('the catch-up merge could not be read');
  }

  if (own.from === plan.ancestor) return plan;

  const mergeChanged = changedInRange(context, `${plan.ancestor}..${own.from}`);

  if (mergeChanged === undefined) {
    return widenedPlan('the catch-up merge could not be read');
  }

  const putBack = own.paths.filter((file) => !plan.paths.includes(file));

  // A rebuilt bundle equal to the ancestor's is among these after a conflict in
  // it, so they are judged as any rerun's paths are. The plan's own review
  // stands for the whole-branch one that check asks for.
  const reason = whyRerunNeedsFullAudit(context, {
    ancestor: own.from,
    hasFullReview: () => true,
    needs: fullAuditNeeds(context, putBack),
  });

  // Where git's own merge holds what the ancestor does, the second diff would
  // repeat the first one's.
  const shownTwice = new Set(
    plan.paths.filter((file) => !mergeChanged.includes(file))
  );
  const ownMergeDiff = {
    from: own.from,
    paths: own.paths.filter((file) => !shownTwice.has(file)),
  };

  return reason === undefined ?
      {...plan, ownMergeDiff, paths: [...plan.paths, ...putBack]}
    : widenedPlan(reason);
};

/**
 * `plan`, or the full one: for a wording check, which fixes no finding, when a
 * follow-up check left some open or more than a Minor, and for any narrow plan
 * whose changes can miss part of a catch-up. A `delta` plan is given what the
 * diff from its ancestor does not show.
 */
export const widenedRerun = (
  context: FlowContext,
  plan: TierPlan
): TierPlan => {
  if (plan.tier === 'full') return plan;

  if (
    plan.tier === 'prose' &&
    (openFollowUpFindings(context).length > 0 ||
      seriousFindings(context).length > 0)
  ) {
    return widenedPlan('the follow-up review found more than Minors');
  }

  const unseen = whyCatchUpUnseen(context, plan.ancestor);

  if (unseen !== undefined) return widenedPlan(unseen);

  // A `prose` plan from a record has no merge in its range, and the whole-branch
  // one already diffs from the merge base.
  return plan.tier === 'delta' ? fromOwnMerge(context, plan) : plan;
};
