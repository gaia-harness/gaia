/**
 * The review of what the audit itself committed, in the default audit and after
 * the first fix of the specialist audit's light route. Each is a new read-only
 * call that never sees what the fixer said.
 */
import {unfinishedPark} from './audit-stop.js';
import {selectCodeChanges} from './comment-only.js';
import {hunksBetween, lineAt} from './line-shift.js';
import {changedPaths} from './path-classes.js';
import {hasOwnFixPrompt} from './prompt-parts.js';
import {REASON_TAGS} from './reason-tags.js';
import type {ReasonTag} from './reason-tags.js';
import {withReopened} from './run-repair.js';
import type {runReview} from './run-review.js';
import {
  findingFile,
  holdsSecurity,
  isFlagged,
  statedProblem,
} from './run-security.js';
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

const isBreakRepair = ({admittedAs}: Finding): boolean =>
  admittedAs === 'fix-break';

const gitFile = ({file, trackedFile}: Finding): string | undefined =>
  trackedFile ?? file;

const isSameProblem = (first: Finding, second: Finding): boolean =>
  statedProblem(first.summary) === statedProblem(second.summary);

/** Whether the audit wrote the line `finding` cites at `after`, or git cannot say. */
const isWritten = (
  context: FlowContext,
  after: string,
  finding: Finding
): boolean => {
  const {line} = finding;
  const file = gitFile(finding);

  return (
    line !== undefined &&
    file !== undefined &&
    lineAt(context, {file, line, raisedAt: after}, context.preAuditHead) ===
      undefined
  );
};

/**
 * Whether `finding` may be `broken`, a repaired break of the same file, come
 * back. The review that reads the repair calls a survivor wrong before its
 * range, and may word it anew, so only a line that predates the audit, away
 * from its edits and from the break, shows a different defect: doubt is a
 * break. A break an earlier run left was written before this audit, so any line
 * of its file counts. This does not catch a reworded report on an untouched
 * line elsewhere in the file of a break this run made.
 */
const isSameBreak = (
  context: FlowContext,
  after: string,
  {broken, finding}: {broken: Finding; finding: Finding}
): boolean => {
  const {line} = finding;
  const file = gitFile(finding);

  if (
    isSameProblem(finding, broken) ||
    context.state.carriedBreaks?.some(({id}) => id === broken.id) === true ||
    line === undefined ||
    broken.line === undefined ||
    file === undefined
  ) {
    return true;
  }

  const hunks = hunksBetween(context, {
    file,
    from: after,
    to: context.preAuditHead,
  });
  // A line the audit wrote, or one beside an edit, where it may have dropped
  // code. A hunk with nothing on the `after` side sits between `start` and the
  // line after it, and unknown hunks count as beside one.
  const isBesideEdit = hunks?.some(({removed, start}) =>
    removed === 0 ?
      line === start || line === start + 1
    : line >= start - 1 && line <= start + removed
  );

  return (
    isBesideEdit !== false ||
    lineAt(
      context,
      {file: gitFile(broken), line: broken.line, raisedAt: broken.raisedAt},
      after
    ) === line
  );
};

// A run that holds a security finding hands its reviews no earlier finding, so
// a repair that did not hold comes back as a new one. Read before the review.
const unnamedRepairs = (
  context: FlowContext,
  after: string
): {
  isMissedBreakRepair: (finding: Finding) => boolean;
  mayBeMissedRepair: (finding: Finding) => boolean;
} => {
  const {findings} = context.state;
  const isSecurityRun = holdsSecurity(findings);
  const fixed =
    isSecurityRun ? findings.filter(({outcome}) => outcome === 'fixed') : [];
  const repairedBreaks = fixed.filter(isBreakRepair);
  const repairedFiles = new Set(
    fixed.filter((finding) => !isBreakRepair(finding)).map(findingFile)
  );

  return {
    isMissedBreakRepair: (finding) =>
      finding.isFromFix !== true &&
      repairedBreaks.some((broken) =>
        findingFile(broken) === findingFile(finding) ?
          isSameBreak(context, after, {broken, finding})
          // Cited at its cause, in another file than the break was.
        : isSameProblem(broken, finding) || isWritten(context, after, finding)
      ),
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
 * added, and an `isHarmless` break that is not kept as a note
 * (`note-finding.ts`). It makes no call when they changed only comments and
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
    context,
    after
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
