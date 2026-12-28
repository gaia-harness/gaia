/**
 * The specialist route's bounded review and fix: both first reviews, the fix
 * rounds with their fix reviews, and the one last round.
 */
import {settleAcceptedConflicts} from './accept-settle.js';
import {openFixBreaks} from './carried-breaks.js';
import {confirmedFindings} from './challenge.js';
import {isRetryPending, parkOnDiscardedTest} from './discarded-test.js';
import {excludeUntracked} from './fix-exclude.js';
import type {EarlierPathsOf} from './fix-session.js';
import {withoutReportedSiblings} from './fix-siblings.js';
import type {FixOutcome} from './fix.js';
import {judgeStanding} from './judge-standing.js';
import {
  authoredOpenMinors,
  deferByDriver,
  sharedAbandonMinors,
} from './minor-rubric.js';
import {takeLaterReview} from './own-fix-review.js';
import {isWordingChecked, recordLeftAfterReview} from './prose-check.js';
import {dropReRaised} from './re-raised-minors.js';
import {
  challenge,
  confirmedForRepair,
  fixRound,
  joinFixes,
  openFindings,
  repairedBy,
  reviewFix,
  withReopened,
} from './run-repair.js';
import type {Flow} from './run-repair.js';
import {firstReviewRange} from './scoped-review.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE} from './state.js';
import {gitText} from './step-helpers.js';
import {failingSuite, parkOnFailingSuite, runDueSuite} from './suite.js';
import {reviewWithTestJudge} from './test-judge.js';
import {newWordingState, openWording} from './wording-beside.js';
import type {WordingState} from './wording-beside.js';

/** Fix reviews after the round-1 review's fix. */
const MAXIMUM_FIX_REVIEWS = 2;

type Bound = {
  /** A fix already made in this bound, which its first fix review reads too. */
  earlier?: FixOutcome;
  /**
   * The last round follows this bound, so a Minor left open may still be fixed
   * there (`authoredOpenMinors` and `sharedAbandonMinors` say which).
   */
  isFollowedByLastRound?: boolean;
  label: string;
};

const maximumFixReviews = ({isFollowedByLastRound}: Bound): number =>
  isFollowedByLastRound === true ? MAXIMUM_FIX_REVIEWS : 1;

// One fix review of `fix`: the next fix when the bound goes on, undefined
// when it stops. The authored Minors it raises ride the next fix too; those the
// last allowed fix review raises wait for the last round, and with none to come
// they are left, and the full loop defers them.
const fixReview = async (
  flow: Flow,
  bound: Bound,
  {fix, review}: {fix: FixOutcome; review: number}
): Promise<FixOutcome | undefined> => {
  const {context} = flow;
  const {isFollowedByLastRound, label} = bound;
  const step =
    isFollowedByLastRound === true ?
      `fix-review-${review}`
    : `${label}-fix-review`;
  const found = await reviewFix(flow, step, fix);
  const major = confirmedForRepair(context, found);
  const minors = authoredOpenMinors(context, found);

  if (review === maximumFixReviews(bound)) {
    if (isFollowedByLastRound !== true) {
      deferByDriver(context, minors, 'last-fix-review');
    }

    return undefined;
  }

  // It reopens the suite's finding, which `confirmedForRepair` then takes.
  const suite = failingSuite(context);

  // Wording findings and Minors an earlier fix left open wait for the last
  // round, unless this review gives the run a round of its own.
  if (major.length === 0 && minors.length === 0 && suite.length === 0) {
    return undefined;
  }

  return fixRound({...flow, isFixReviewed: true}, step, [
    ...confirmedForRepair(context, context.state.findings),
    ...authoredOpenMinors(context, context.state.findings),
    ...openWording(context, context.wording),
  ]);
};

// One review's findings through a fix and at most `maximumFixReviews`
// fix reviews. `runFix` says which Minors are fixed.
const boundedFix = async (
  flow: Flow,
  findings: readonly Finding[],
  bound: Bound
): Promise<void> => {
  const {earlier, isFollowedByLastRound, label} = bound;
  const maximum = maximumFixReviews(bound);
  const targets = openFindings(withoutReportedSiblings(flow.context, findings));
  let fix: FixOutcome | undefined = earlier;

  if (earlier === undefined || targets.length > 0) {
    const made = await fixRound({...flow, isFixReviewed: true}, label, targets);

    fix = earlier === undefined ? made : joinFixes(earlier, made);
  }

  let review = 1;

  while (fix?.isCommitted === true && review <= maximum) {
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
    `${label}: still standing after ${maximum} fix review${maximum === 1 ? '' : 's'}`,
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
    await boundedFix(flow, failing, {label: 'test-suite'});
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
  const {context, ownFixReviews, steps} = flow;

  if (
    !fix.isCommitted ||
    (ownFixReviews !== undefined &&
      !takeLaterReview(context, ownFixReviews, {fix, label}))
  ) {
    parkOnDiscardedTest(context);

    return;
  }

  await reviewFix(flow, `${label}-fix-review`, fix);
  await judgeStanding(
    flow,
    `${label}: still standing after its fix review`,
    'after-last-round'
  );

  const gatedHead = gitText(context, 'rev-parse', 'HEAD');

  await settleSuite(flow);

  // A repair of the suite lands after the final tier passed, so that tier runs
  // again on it. It ends: the run has one such repair.
  if (gitText(context, 'rev-parse', 'HEAD') !== gatedHead) {
    await reviewOnce(
      flow,
      `${label}-suite`,
      await steps.repairFinalGate(context)
    );
  }
};

/**
 * One fix and one fix review of the Minors `authoredOpenMinors` returns, of the
 * open wording findings, and of a failing test suite. A Minor whose abandoned
 * fix others shared gets a fix of its own: before the shared fix when
 * `authoredOpenMinors` leaves it out, after it when the shared fix took it and
 * left it open, so one bad repair cannot cost the rest theirs. With none left
 * it does not run.
 */
const lastRound = async (
  flow: Flow,
  wording: undefined | WordingState
): Promise<void> => {
  const {context} = flow;
  const left = [
    ...failingSuite(context),
    ...authoredOpenMinors(context, context.state.findings),
    ...openWording(context, wording),
  ];

  const alone = sharedAbandonMinors(context, context.state.findings).filter(
    (finding) => !left.includes(finding)
  );

  if (left.length === 0 && alone.length === 0) return;

  const retried: Finding[] = [];
  let earlier: FixOutcome | undefined;

  // Entries fixed apart can be one defect, so a later fix's claim counts on what
  // an earlier one of this round committed.
  const repairs: EarlierPathsOf[] = [];

  const fixNext = async (
    label: string,
    findings: readonly Finding[]
  ): Promise<void> => {
    const flowOfFix = {
      ...flow,
      earlierPathsOf: (target: Finding) => [
        ...new Set(repairs.flatMap((pathsOf) => pathsOf(target))),
      ],
      isFixReviewed: true,
    };
    const fix = await fixRound(
      flowOfFix,
      label,
      openFindings(withoutReportedSiblings(context, findings))
    );
    const repair = repairedBy(flowOfFix, fix);

    if (repair !== undefined) repairs.push(repair);

    earlier = earlier === undefined ? fix : joinFixes(earlier, fix);
  };

  const retryAlone = async (findings: readonly Finding[]): Promise<void> => {
    for (const finding of findings) {
      retried.push(finding);
      // eslint-disable-next-line no-await-in-loop -- each fix commits on the one before it
      await fixNext(`last-round-retry-${retried.length}`, [finding]);
    }
  };

  await retryAlone(alone);

  if (left.length > 0) {
    await fixNext('last-round', left);
    await retryAlone(
      sharedAbandonMinors(context, context.state.findings).filter(
        (finding) => !retried.includes(finding)
      )
    );
  }

  // Every fix is made, so this is the round's one fix review and its judge.
  await boundedFix(flow, [], {earlier, label: 'last-round'});
  recordLeftAfterReview(context, openWording(context, wording));
};

// Before the challengers, since none reads the PR body.
const recordPrBody = (found: readonly Finding[]): void => {
  for (const finding of found) {
    if (finding.file === PR_BODY_FILE) finding.outcome = 'recorded';
  }
};

const recordUnfixedPrReview = (
  context: FlowContext,
  found: readonly Finding[]
): void => {
  const fixable = authoredOpenMinors(context, found);

  for (const finding of openFindings(found)) {
    if (!isCriticalOrMajor(finding) && !fixable.includes(finding)) {
      finding.outcome = 'recorded';
    }
  }
};

/**
 * The PR review alone, for a rerun that has no first review to run beside:
 * PR-review Critical and Major take the fix path with one fix review; its
 * polish, PR-body findings and the Minors no fix takes (`isFixableMinor`) are
 * recorded, never fixed. Its authored Minors are fixed too, with any an earlier
 * fix left open (`authoredOpenMinors`) and the `carried` ones a parked run at
 * this head left unfixed.
 */
export const prReviewPath = async (
  flow: Flow,
  carried: readonly Finding[] = []
): Promise<void> => {
  const {context, steps} = flow;

  // The PR review's guard refuses untracked files, and no fix may have hidden them yet.
  excludeUntracked(context);

  const reviewed = await withReopened(context, async () =>
    steps.runPrReview(context)
  );

  const isKept = dropReRaised(context, reviewed.found, carried);
  const found = reviewed.found.filter(isKept);
  const unchallenged = reviewed.unchallenged.filter(isKept);

  recordPrBody(found);
  await challenge(flow, openFindings(unchallenged));

  const minors = authoredOpenMinors(context, [
    ...new Set([
      ...found,
      ...carried.filter(isKept),
      ...context.state.findings,
    ]),
  ]);

  recordUnfixedPrReview(context, found);

  const major = confirmedFindings(found);

  if (major.length > 0 || minors.length > 0) {
    await boundedFix(flow, [...major, ...minors], {label: 'pr-review'});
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

/** The first review, the PR review and the test judge, side by side on the same head. */
export const firstReviews = async (flow: Flow): Promise<FirstFindings> => {
  const {context, steps} = flow;
  const {range, scope} = firstReviewRange(context, {isSpecialist: true});
  let prReview: readonly Finding[] = [];
  const {answer, weakTests} = await reviewWithTestJudge(
    context,
    async (reading) =>
      withReopened(context, async () => {
        const pair = await steps.runReviewPair(
          reading,
          {label: 'Review', scope, step: 'review'},
          range
        );

        ({prReview} = pair);

        return [...new Set([...pair.review, ...pair.prReview])];
      })
  );

  return {
    ...answer,
    found: [
      ...new Set([...answer.found, ...weakTests, ...openFixBreaks(context)]),
    ],
    prReview,
  };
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

  recordPrBody(prReview);

  // A carried finding skips the challengers, not the fix.
  settleAcceptedConflicts(context.state.headAccepts ?? [], found);
  await challenge(flow, openFindings(unchallenged));

  recordUnfixedPrReview(context, prReview);

  const wording =
    isWordingChecked(context) ?
      newWordingState(context.preAuditHead)
    : undefined;

  await boundedFix({...flow, context: {...context, wording}}, found, {
    isFollowedByLastRound: true,
    label: 'review',
  });
  await lastRound(flow, wording);
  await settleSuite(flow);
};
