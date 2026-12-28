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
import {withReopened} from './run-repair.js';
import type {runReview} from './run-review.js';
import {findingFile, holdsSecurity} from './run-security.js';
import {ownFixRange} from './scoped-review.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, logEvent} from './state.js';
import {gitText} from './step-helpers.js';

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

const record = (finding: Finding, note: string): void => {
  finding.outcome = 'recorded';
  finding.notes.push(note);
};

// A review with no `worked_before` answer may be naming a break, so only a
// plain no keeps a new finding from being repaired.
const isBreak = ({workedBefore}: Finding, isNew: boolean): boolean =>
  isNew ? workedBefore !== false : workedBefore === true;

const unrepairedReason = ({isFromFix}: Finding): string =>
  isFromFix === true ?
    "the audit's fix wrote it and broke nothing with it: recorded, not repaired"
  : "nothing the audit's fix broke: recorded, not repaired";

const isHarmless = (finding: Finding): boolean =>
  finding.isRareAndHarmless === true &&
  !finding.isSecurity &&
  !isCriticalOrMajor(finding);

/**
 * Reviews what the audit committed since `reviews.reviewedTo`, and returns the
 * findings a repair takes: what the commits broke, and the earlier findings
 * they did not repair. It records any other defect, such as an older one or a
 * weak test the commits added, and a
 * break that is both rare and harmless. It makes no call when they changed only comments and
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

    if (isBreak(finding, isNew)) {
      if (isHarmless(finding)) {
        record(finding, "an audit's fix broke it: rare and harmless, recorded");
      } else {
        finding.admittedAs = 'fix-break';
        toRepair.push(finding);
      }
    } else if (isNew && !unnamedRepairs.has(findingFile(finding))) {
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
 * it after the repair, and again once no review is left.
 */
export const parkOnFixBreaks = ({state}: FlowContext): void => {
  const broken = state.findings.filter(
    (finding) => finding.admittedAs === 'fix-break' && !isSettled(finding)
  );
  const [first] = broken;

  if (first === undefined) return;

  throw new AuditStop(
    'parked',
    `the audit's own fix broke something that is still broken: ${publicName(first)}`,
    broken
  );
};
