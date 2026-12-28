/**
 * The review of what the audit itself committed, in the default audit and after
 * the first fix of the specialist audit's light route. Each is a new read-only
 * call that never sees what the fixer said.
 */
import {unfinishedPark} from './audit-stop.js';
import {selectCodeChanges} from './comment-only.js';
import {changedPaths} from './path-classes.js';
import {hasOwnFixPrompt} from './prompt-parts.js';
import {REASON_TAGS} from './reason-tags.js';
import type {ReasonTag} from './reason-tags.js';
import {withReopened} from './run-repair.js';
import type {runReview} from './run-review.js';
import {findingFile, holdsSecurity, isFlagged} from './run-security.js';
import {ownFixRange} from './scoped-review.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, logEvent} from './state.js';
import {gitText} from './step-helpers.js';
import {isTestFile} from './tier.js';

/** The first review can lead to one repair, and the second reads that repair. */
const MAXIMUM_REVIEWS = 2;

/** How far the reviews of one run's own fixes have come. */
export type OwnFixReviews = {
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

/** Whether no review is left to read another fix. */
export const areReviewsSpent = ({spent}: OwnFixReviews): boolean =>
  spent >= MAXIMUM_REVIEWS;

/** Whether a judge's redirect may still buy a fix. */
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
 * Whether the run's bound lets a fix review read `fix`, a later stage's commit,
 * counting it against the bound when it changed code. Parks when it did and no
 * review is left.
 */
export const takeLaterReview = (
  context: FlowContext,
  reviews: OwnFixReviews,
  {fix, label}: {fix: {after: string; before: string}; label: string}
): boolean => {
  const isCode = hasCode(context, fix);

  if (!areReviewsSpent(reviews)) {
    reviews.spent += Number(isCode);

    return true;
  }

  // Nothing is left to read it, and only code needs reading.
  if (isCode) {
    throw unfinishedPark(
      `the ${label} fix changed code after both fix reviews were spent`
    );
  }

  return false;
};

const record = (
  finding: Finding,
  {note, tag}: {note: string; tag: ReasonTag}
): void => {
  finding.outcome = 'recorded';
  finding.recordedTag = tag;
  finding.notes.push(note);

  // An earlier review's break mark would park the run on what is now recorded.
  if (finding.admittedAs === 'fix-break') delete finding.admittedAs;
};

// A review with no `worked_before` answer may be naming a break, so only a
// plain no keeps a new finding from being repaired.
const isBreak = ({workedBefore}: Finding, isNew: boolean): boolean =>
  isNew ? workedBefore !== false : workedBefore === true;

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

const isHarmless = (finding: Finding): boolean =>
  finding.isRareAndHarmless === true &&
  !finding.isSecurity &&
  !isCriticalOrMajor(finding);

// A run that holds a security finding hands its reviews no earlier finding, so
// a repair that did not hold comes back as a new one. Read before the review.
const unnamedRepairs = (
  findings: readonly Finding[]
): {
  isMissedBreakRepair: (finding: Finding) => boolean;
  mayBeMissedRepair: (finding: Finding) => boolean;
} => {
  const isSecurityRun = holdsSecurity(findings);
  const fixed =
    isSecurityRun ? findings.filter(({outcome}) => outcome === 'fixed') : [];
  const repairedFiles = new Set(fixed.map(findingFile));
  const repairedBreakFiles = new Set(
    fixed.filter(({admittedAs}) => admittedAs === 'fix-break').map(findingFile)
  );

  return {
    // The review calls such a one wrong before its range, so only the file
    // tells that it is a break still there.
    isMissedBreakRepair: (finding) =>
      finding.isFromFix !== true &&
      repairedBreakFiles.has(findingFile(finding)),
    // In the file it was to repair, or, for a hole only half closed, a
    // security finding in any file.
    mayBeMissedRepair: (finding) =>
      repairedFiles.has(findingFile(finding)) ||
      (isSecurityRun && isFlagged(finding)),
  };
};

/**
 * Reviews what the audit committed since `reviews.reviewedTo`, and returns the
 * findings a repair takes: what the commits broke, faulty code they wrote that
 * is Critical, Major or security, and the earlier findings they did not repair.
 * It records any other defect, such as an older one or a weak test the commits
 * added, and a break that is both rare and harmless. It makes no call when they changed only comments and
 * docs, or when the merge base has no prompt for this review. `reading` is the
 * context for a review that runs beside other calls.
 */
export const reviewOwnFixes = async (
  {
    context,
    reading = context,
    steps,
  }: {
    context: FlowContext;
    reading?: FlowContext;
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
  const earlier = new Set(context.state.findings);
  const {isMissedBreakRepair, mayBeMissedRepair} = unnamedRepairs(
    context.state.findings
  );

  // So that only what this answer says is read below.
  for (const finding of earlier) delete finding.workedBefore;

  const {found} = await withReopened(context, async () =>
    steps.runReview(
      reading,
      {isOwnFix: true, label: 'Fix review', scope, step},
      range
    )
  );
  // A finding still open when the review ran is not among `found`, though the
  // answer may report under its id that the commit broke something there.
  const reReported = [...earlier].filter(
    ({outcome, workedBefore}) => outcome === 'open' && workedBefore === true
  );
  const toRepair: Finding[] = [];

  for (const finding of new Set([...found, ...reReported])) {
    const isNew = !earlier.has(finding);

    // No check of the brief reads what this review claims a new finding breaks.
    if (isNew) delete finding.requirement;

    const isBroken = [
      isBreak(finding, isNew),
      isNew && isMissedBreakRepair(finding),
      isSeriousFixCode(finding),
    ].includes(true);

    if (isBroken && isHarmless(finding)) {
      record(finding, {
        note: "an audit's fix broke it: rare and harmless, recorded",
        tag: REASON_TAGS.rareAndHarmless,
      });
    } else if (isBroken) {
      finding.admittedAs = 'fix-break';
      toRepair.push(finding);
    } else if (
      isNew &&
      (finding.isFromFix === true || !mayBeMissedRepair(finding))
    ) {
      record(finding, unrepairedReason(finding));
    } else {
      toRepair.push(finding);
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
