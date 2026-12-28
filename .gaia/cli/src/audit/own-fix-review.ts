/**
 * The review of what the audit itself committed, in the default audit and after
 * the first fix of the specialist audit's light route. Each is a new read-only
 * call that never sees what the fixer said.
 */
import {AuditStop} from './audit-stop.js';
import {publicName} from './challenge.js';
import {selectCodeChanges} from './comment-only.js';
import {isSettled} from './finding-threads-store.js';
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
  // Such a run hands its reviews no earlier finding, so a repair that did not
  // hold comes back as a new one, in the file it was to repair.
  const unnamedRepairs = new Set(
    holdsSecurity(context.state.findings) ?
      context.state.findings
        .filter(({outcome}) => outcome === 'fixed')
        .map(findingFile)
    : []
  );
  const {found} = await withReopened(context, async () =>
    steps.runReview(
      reading,
      {isOwnFix: true, label: 'Fix review', scope, step},
      range
    )
  );
  const toRepair: Finding[] = [];

  for (const finding of found) {
    const isNew = !earlier.has(finding);

    // No check of the brief reads what this review claims a new finding breaks.
    if (isNew) delete finding.requirement;

    if (isBreak(finding, isNew) || isSeriousFixCode(finding)) {
      if (isHarmless(finding)) {
        record(finding, {
          note: "an audit's fix broke it: rare and harmless, recorded",
          tag: REASON_TAGS.rareAndHarmless,
        });
      } else {
        finding.admittedAs = 'fix-break';
        toRepair.push(finding);
      }
    } else if (
      isNew &&
      (finding.isFromFix === true || !unnamedRepairs.has(findingFile(finding)))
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

/**
 * Parks on whatever an audit's fix broke and nothing repaired, a Minor too. Call
 * it after the repair, and again once no review is left. `isEveryStageRun` says
 * that this park cuts no stage short, so accepting it needs no further audit.
 */
export const parkOnFixBreaks = (
  {state}: FlowContext,
  {isEveryStageRun = false}: {isEveryStageRun?: boolean} = {}
): void => {
  const broken = state.findings.filter(
    (finding) => finding.admittedAs === 'fix-break' && !isSettled(finding)
  );
  const [first] = broken;

  if (first === undefined) return;

  if (isEveryStageRun) state.isEveryStageRun = true;

  throw new AuditStop(
    'parked',
    `the audit's own fix broke something that is still broken: ${publicName(first)}`,
    broken
  );
};
