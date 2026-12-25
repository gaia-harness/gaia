/**
 * The specialist route's bounded review and fix: both first reviews, the fix
 * rounds with their fix reviews, and the one last round.
 */
import {settleAcceptedConflicts} from './accept-settle.js';
import {confirmedFindings} from './challenge.js';
import {isRetryPending, parkOnDiscardedTest} from './discarded-test.js';
import {withoutReportedSiblings} from './fix-siblings.js';
import type {FixOutcome} from './fix.js';
import {joinSameLine} from './join-findings.js';
import {judgeStanding} from './judge-standing.js';
import {authoredOpenMinors, deferByDriver} from './minor-rubric.js';
import {recordLeft} from './prose-check.js';
import {dropReRaised} from './re-raised-minors.js';
import {
  challenge,
  confirmedForRepair,
  fixRound,
  openFindings,
  reviewFix,
  withReopened,
} from './run-repair.js';
import type {Flow} from './run-repair.js';
import {firstReviewRange} from './scoped-review.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE} from './state.js';
import {failingSuite, parkOnFailingSuite, runDueSuite} from './suite.js';
import {newWordingState, openWording} from './wording-beside.js';
import type {WordingState} from './wording-beside.js';

/** Fix reviews after the round-1 review's fix. */
const MAXIMUM_FIX_REVIEWS = 2;

type Bound = {
  /** The last round follows this bound, so it takes every Minor left open. */
  isFollowedByLastRound?: boolean;
  label: string;
  maximumFixReviews: number;
};

// One fix review of `fix`: the next fix when the bound goes on, undefined
// when it stops. The authored Minors it raises ride the next fix too; those the
// last allowed fix review raises wait for the last round, and with none to come
// they are left, and the full loop defers them.
const fixReview = async (
  flow: Flow,
  {isFollowedByLastRound, label, maximumFixReviews}: Bound,
  {fix, review}: {fix: FixOutcome; review: number}
): Promise<FixOutcome | undefined> => {
  const {context} = flow;
  const step =
    maximumFixReviews === 1 ? `${label}-fix-review` : `fix-review-${review}`;
  const found = await reviewFix(flow, step, fix);
  const major = confirmedForRepair(context, found);
  const minors = authoredOpenMinors(context, found);

  if (review === maximumFixReviews) {
    if (isFollowedByLastRound !== true) {
      deferByDriver(context, minors, 'last-fix-review');
    }

    return undefined;
  }

  const suite = failingSuite(context);

  // Wording findings and Minors an earlier fix left open wait for the last
  // round, unless this review gives the run a round of its own.
  if (major.length === 0 && minors.length === 0 && suite.length === 0) {
    return undefined;
  }

  return fixRound(flow, step, [
    ...new Set([
      ...suite,
      ...confirmedForRepair(context, context.state.findings),
      ...authoredOpenMinors(context, context.state.findings),
      ...minors,
      ...openWording(context, context.wording),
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
  const {isFollowedByLastRound, label, maximumFixReviews} = bound;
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
      isParkHeld:
        isFollowedByLastRound === true && isRetryPending(flow.context),
    },
    `${label}: still standing after ${maximumFixReviews} fix review${maximumFixReviews === 1 ? '' : 's'}`,
    isFollowedByLastRound === true ? 'round' : 'last-fix-review'
  );
};

/**
 * Leaves no commit without a passing suite: runs one still due, gives a failing
 * one the run's one repair, with its fix review and its rerun, and parks when it
 * still fails.
 */
export const settleSuite = async (flow: Flow): Promise<void> => {
  const {context, steps} = flow;
  const {suite} = context;

  await runDueSuite(context, 'due', steps.runSuite);

  const failing = failingSuite(context);

  if (suite === undefined || failing.length === 0) return;

  if (!suite.isRepairSpent) {
    suite.isRepairSpent = true;
    await boundedFix(flow, failing, {
      label: 'test-suite',
      maximumFixReviews: 1,
    });
    await runDueSuite(context, 'repaired', steps.runSuite);
  }

  parkOnFailingSuite(context);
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
  await settleSuite(flow);
};

/**
 * One fix and one fix review of every authored Minor no fix has settled, of the
 * open wording findings, and of a failing test suite. With none left it does
 * not run. The final wording check reads what it writes.
 */
const lastRound = async (flow: Flow, wording: WordingState): Promise<void> => {
  const {context} = flow;
  const left = [
    ...failingSuite(context),
    ...authoredOpenMinors(context, context.state.findings),
    ...openWording(context, wording),
  ];

  if (left.length === 0) return;

  await boundedFix(flow, left, {label: 'last-round', maximumFixReviews: 1});
  recordLeft(context, openWording(context, wording), 'no fix of it landed');
};

// What a fix never takes from the PR review: its findings about the PR body,
// and its Minors off the pull request's own lines or past a fix's reach.
const recordUnfixedPrReview = (
  context: FlowContext,
  found: readonly Finding[]
): void => {
  const fixable = authoredOpenMinors(context, found);

  for (const finding of openFindings(found)) {
    if (
      finding.file === PR_BODY_FILE ||
      (!isCriticalOrMajor(finding) && !fixable.includes(finding))
    ) {
      finding.outcome = 'recorded';
    }
  }
};

/**
 * The PR review alone, for a rerun that has no first review to run beside:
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

  await settleSuite(flow);
};

/** What the specialist route's first fix round starts from. */
export type FirstFindings = {
  found: readonly Finding[];
  prReview: readonly Finding[];
  /** Those of `found` still to challenge. */
  unchallenged: readonly Finding[];
};

/** The first review and the PR review, side by side on the same head. */
export const firstReviews = async (flow: Flow): Promise<FirstFindings> => {
  const {context, steps} = flow;
  const {range, scope} = firstReviewRange(context, {isSpecialist: true});
  let prReview: readonly Finding[] = [];
  const reviewed = await withReopened(context, async () => {
    const pair = await steps.runReviewPair(
      context,
      {label: 'Review', scope, step: 'review'},
      range
    );

    ({prReview} = pair);

    return [...new Set([...pair.review, ...pair.prReview])];
  });

  return {...reviewed, prReview};
};

/**
 * The specialist route after its reviews: the challengers, the bounded fix of
 * both reviews' findings, and the last round.
 */
export const specialistRounds = async (
  flow: Flow,
  {found, prReview, unchallenged}: FirstFindings
): Promise<void> => {
  const {context} = flow;

  // A finding about the PR body is settled first: no challenger reads the body.
  for (const finding of prReview) {
    if (finding.file === PR_BODY_FILE) finding.outcome = 'recorded';
  }

  // A carried finding skips the challengers, not the fix.
  settleAcceptedConflicts(context.state.headAccepts ?? [], found);
  await challenge(flow, openFindings(unchallenged));

  const isKept = joinSameLine(context, found);

  recordUnfixedPrReview(context, prReview.filter(isKept));

  const wording = newWordingState(context.preAuditHead);

  await boundedFix(
    {...flow, context: {...context, wording}},
    found.filter(isKept),
    {
      isFollowedByLastRound: true,
      label: 'review',
      maximumFixReviews: MAXIMUM_FIX_REVIEWS,
    }
  );
  await lastRound(flow, wording);
  await settleSuite(flow);
};
