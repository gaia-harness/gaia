/**
 * The review of what the audit itself committed, in the default audit and after
 * the first fix of the specialist audit's light route. Each is a new read-only
 * call that never sees what the fixer said.
 */
import {unfinishedPark} from './audit-stop.js';
import {selectCodeChanges} from './comment-only.js';
import {
  answeredFindings,
  beforeFixReview,
  isBreak,
  isHarmless,
  keepsUnnoticed,
  markFixBreak,
  mayBreakRequirement,
  recordHarmlessBreak,
  recordReviewed,
  unnamedRepairs,
} from './fix-breaks.js';
import {changedPaths} from './path-classes.js';
import {hasOwnFixPrompt} from './prompt-parts.js';
import {REASON_TAGS} from './reason-tags.js';
import type {ReasonTag} from './reason-tags.js';
import {
  admitRequirementBreaks,
  trackGainedClaims,
} from './requirement-admit.js';
import {withReopened} from './run-repair.js';
import type {runReview} from './run-review.js';
import {isFlagged} from './run-security.js';
import {ownFixRange} from './scoped-review.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, logEvent} from './state.js';
import {gitText} from './step-helpers.js';
import {isTestFile} from './tier.js';

/**
 * The first review can lead to one repair, and the second reads that repair. A
 * fix of a red required check is reviewed past this bound too.
 */
const MAXIMUM_REVIEWS = 2;

/** How far the reviews of one run's own fixes have come. */
export type OwnFixReviews = {
  /** The next commit `takeLaterReview` is asked about fixes a red required check. */
  isCiFixNext?: boolean;
  /** A judge's redirect or the repair has taken the one repair. */
  isRepairSpent?: boolean;
  /** The commit up to which nothing the audit committed is left to review. */
  reviewedTo: string;
  spent: number;
};

export const startOwnFixReviews = (since: string): OwnFixReviews => ({
  reviewedTo: since,
  spent: 0,
});

/** Whether no review is left for another fix, except one of a red required check. */
export const areReviewsSpent = ({spent}: OwnFixReviews): boolean =>
  spent >= MAXIMUM_REVIEWS;

/** Whether the bound still allows a fix, such as one a judge's redirect buys. */
export const isRedirectLeft = (reviews: OwnFixReviews): boolean =>
  reviews.isRepairSpent !== true && !areReviewsSpent(reviews);

/** Whether the commits changed more than comments and docs. */
const hasCode = (
  context: FlowContext,
  {after, before}: {after: string; before: string}
): boolean => {
  const paths = changedPaths(context, `${before}..${after}`);

  return (
    paths === undefined ||
    selectCodeChanges(context, paths, {since: before, until: after}).length > 0
  );
};

/**
 * Whether a fix review reads `fix`, a later stage's commit: only one that
 * changed code, which it counts against the run's bound. Parks when no review
 * is left for it, unless it is a CI fix (`isCiFixNext`), which always gets one.
 */
export const takeLaterReview = (
  context: FlowContext,
  reviews: OwnFixReviews,
  {fix, label}: {fix: {after: string; before: string}; label: string}
): boolean => {
  const isCiFix = reviews.isCiFixNext === true;

  delete reviews.isCiFixNext;

  if (!hasCode(context, fix)) return false;

  if (!isCiFix && areReviewsSpent(reviews)) {
    throw unfinishedPark(
      `the ${label} fix changed code after both fix reviews were spent`
    );
  }

  reviews.spent += 1;

  return true;
};

const unrepairedReason = ({
  isFromFix,
}: Finding): {note: string; tag: ReasonTag} =>
  isFromFix === true ?
    {
      note: "the audit's fix wrote it and broke nothing with it: recorded, not repaired",
      tag: REASON_TAGS.writtenByFix,
    }
  : {
      note: "nothing the audit's fix broke: recorded, not repaired",
      tag: REASON_TAGS.olderThanFix,
    };

// Only a test or a sentence the fix wrote badly may be left: faulty code at
// these weights is repaired, whatever the review says it broke.
const isSeriousFixCode = (finding: Finding): boolean =>
  finding.isFromFix === true &&
  (isFlagged(finding) || isCriticalOrMajor(finding)) &&
  !isTestFile(finding.file) &&
  !finding.file.endsWith('.md');

/**
 * Reviews what the audit committed since `reviews.reviewedTo`, and returns the
 * findings a repair takes: what the commits broke, faulty code they wrote that
 * is Critical, Major or security, the earlier findings they did not repair, and
 * any other new finding that a check of the brief agrees breaks a stated
 * requirement. It records any other defect, such as an older one or a weak test
 * the commits added, and an `isHarmless` break that breaks no such requirement
 * and is not kept as a note (`note-finding.ts`); one no user would notice was
 * recorded as it was raised.
 * It makes no call when they changed only comments and docs, or when the merge
 * base has no prompt for this review.
 */
export const reviewOwnFixes = async (
  {
    context,
    steps,
  }: {
    context: FlowContext;
    steps: {runReview: typeof runReview};
  },
  reviews: OwnFixReviews
): Promise<Finding[]> => {
  const before = reviews.reviewedTo;
  const after = gitText(context, 'rev-parse', 'HEAD');

  if (after === before) return [];

  reviews.reviewedTo = after;

  if (!hasOwnFixPrompt(context) || !hasCode(context, {after, before})) {
    logEvent(context, {after, before, kind: 'own-fix-review-skipped'});

    return [];
  }

  reviews.spent += 1;

  const step = `own-fix-review-${reviews.spent}`;
  const {range, scope} = ownFixRange(context, step, {after, before});
  const repairs = unnamedRepairs(context, after);
  const {isMissedBreakRepair, mayBeMissedRepair} = repairs;
  const earlier = beforeFixReview(context);
  const gainedClaims = trackGainedClaims(context);

  const {found} = await withReopened(context, async () =>
    steps.runReview(
      context,
      {isOwnFix: true, label: 'Fix review', scope, step},
      range
    )
  );
  const toRepair: Finding[] = [];

  // One no user would notice is recorded already, whatever broke it.
  const judged = answeredFindings(found, earlier).filter(
    (finding) => earlier.has(finding) || !keepsUnnoticed(finding, repairs)
  );

  const isBrokenByFix = (finding: Finding): boolean => {
    const isNew = !earlier.has(finding);

    return [
      isBreak(finding, isNew),
      isNew && isMissedBreakRepair(finding),
      isSeriousFixCode(finding),
    ].includes(true);
  };

  const isRecordedHarmless = ({recordedTag}: Finding): boolean =>
    recordedTag === REASON_TAGS.rareAndHarmless;
  const harmlessBeforeCheck = new Set(judged.filter(isRecordedHarmless));
  // The loop below would record or repair again a break that the brief's check
  // has just recorded as harmless.
  const isLeftToSettle = (finding: Finding): boolean =>
    !isRecordedHarmless(finding) || harmlessBeforeCheck.has(finding);

  // The marks go on even when a check stops the run, since its record is how a
  // later run learns of the breaks.
  try {
    await admitRequirementBreaks(
      context,
      // A Critical or Major that is an earlier finding, or that the fix broke, is
      // repaired whatever it claims.
      [
        ...judged.filter(
          (finding) =>
            !isCriticalOrMajor(finding) ||
            (!earlier.has(finding) && !isBrokenByFix(finding))
        ),
        ...gainedClaims(),
      ],
      {isOwnFixReview: true}
    );
  } finally {
    for (const finding of judged.filter(isLeftToSettle)) {
      const isNew = !earlier.has(finding);
      const isBroken = isBrokenByFix(finding);

      // A new finding keeps only a claim the brief's check has confirmed, or one
      // whose check never answered, which the next run asks.
      if (
        isNew &&
        finding.admittedAs !== 'requirement' &&
        finding.isRequirementUnchecked !== true
      ) {
        delete finding.requirement;
      }

      if (
        isBroken &&
        isHarmless(finding) &&
        !mayBreakRequirement(finding, {isNew})
      ) {
        recordHarmlessBreak(finding);
      } else if (isBroken) {
        markFixBreak(finding);
        toRepair.push(finding);
      } else if (
        isNew &&
        finding.requirement === undefined &&
        (finding.isFromFix === true || !mayBeMissedRepair(finding))
      ) {
        recordReviewed(finding, unrepairedReason(finding));
      } else {
        toRepair.push(finding);
      }
    }
  }

  logEvent(context, {
    breaks: toRepair.filter(({admittedAs}) => admittedAs === 'fix-break')
      .length,
    kind: 'own-fix-review',
    range,
    step,
    toRepair: toRepair.length,
  });

  return toRepair;
};
