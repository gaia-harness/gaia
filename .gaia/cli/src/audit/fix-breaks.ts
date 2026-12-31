/**
 * What the audit's own fix broke: which findings of a fix review name a break,
 * and the one rule both audits settle such a Minor by when it is not held as
 * security. One that breaks no stated requirement, and that no user would
 * notice or that is rare and harmless, is recorded. Any other is repaired while
 * a repair is left, and listed when none is (`settleLeftovers`).
 */
import {recordedAccepts, settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {hunksBetween, lineAt} from './line-shift.js';
import {isSecurityHeld} from './minor-rubric.js';
import {REASON_TAGS} from './reason-tags.js';
import type {ReasonTag} from './reason-tags.js';
import {isAdmittedClaim} from './requirement-claim.js';
import {
  findingFile,
  holdsSecurity,
  isFlagged,
  markRunSecurity,
  runSecuritySet,
  statedProblem,
} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, isWeakTest, PR_BODY_FILE} from './state.js';
import {isSecurityCategory} from './step-helpers.js';
import {isUnnoticed, reopenUnnoticed} from './unnoticed-minor.js';

/** Records `finding` with the reason tag its row shows. */
export const recordReviewed = (
  finding: Finding,
  {note, tag}: {note: string; tag: ReasonTag}
): void => {
  finding.outcome = 'recorded';
  finding.recordedTag = tag;
  finding.notes.push(note);

  // An earlier review's break mark would park the run on what is now recorded.
  if (finding.admittedAs === 'fix-break') delete finding.admittedAs;
};

/**
 * Marks `finding` as a break of an audit's fix. Its claim stays marked
 * unchecked, so nothing publishes it, unless a check of the brief admitted it.
 */
export const markFixBreak = (finding: Finding): void => {
  if (finding.requirement !== undefined) {
    finding.isRequirementUnchecked = !isAdmittedClaim(finding);
  }

  finding.admittedAs = 'fix-break';
};

/**
 * Whether the review of an audit's fix says that fix broke `finding`. An answer
 * with no `worked_before` may be naming a break, so a new finding with
 * none counts as one.
 */
export const isBreak = ({workedBefore}: Finding, isNew: boolean): boolean =>
  isNew ? workedBefore !== false : workedBefore === true;

/** Whether `finding` is a rare and harmless Minor. */
export const isHarmless = (finding: Finding): boolean =>
  finding.isRareAndHarmless === true &&
  !finding.isSecurity &&
  !isCriticalOrMajor(finding);

/**
 * Whether a check of the brief was asked about the requirement `finding` still
 * claims, and agreed or has yet to answer: no `isHarmless` record settles such a
 * break. A rejected claim is deleted. A finding raised again takes an admitted
 * claim from the entry it replaces without that entry's mark, so one that is not
 * new is also read by `isAdmittedClaim`.
 */
export const mayBreakRequirement = (
  finding: Finding,
  {isNew}: {isNew: boolean}
): boolean =>
  finding.requirement !== undefined &&
  (finding.isRequirementUnchecked !== undefined ||
    (!isNew && isAdmittedClaim(finding)));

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

/**
 * A run that holds a security finding can keep earlier findings from its reviews
 * (`scoped-review.ts`), so a repair that did not hold can come back as a new
 * one. Read before the review.
 */
export const unnamedRepairs = (
  context: FlowContext,
  after: string
): {
  isMissedBreakRepair: (finding: Finding) => boolean;
  mayBeMissedRepair: (finding: Finding) => boolean;
} => {
  const {findings} = context.state;
  const isSecurityRun = holdsSecurity(findings);
  const fixed =
    isSecurityRun ?
      findings.filter(
        (finding) => finding.outcome === 'fixed' && !isWeakTest(finding)
      )
    : [];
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

/** Records a break of an audit's fix that is rare and harmless. */
export const recordHarmlessBreak = (finding: Finding): void => {
  // The row's tag reads a claimed requirement first, which would hide why this
  // one is recorded.
  delete finding.requirement;

  if (finding.admittedAs === 'requirement') delete finding.admittedAs;

  recordReviewed(finding, {
    note: "an audit's fix broke it: rare and harmless, recorded",
    tag: REASON_TAGS.rareAndHarmless,
  });
};

const isMissedRepair = (
  finding: Finding,
  {isMissedBreakRepair, mayBeMissedRepair}: ReturnType<typeof unnamedRepairs>
): boolean =>
  isMissedBreakRepair(finding) ||
  (finding.workedBefore !== true &&
    finding.isFromFix !== true &&
    mayBeMissedRepair(finding));

/**
 * Whether `finding`, new from the review of an audit's fix, stays recorded as one
 * no user would notice. A repair that did not hold was worth a fix, so one that
 * may be that is opened again.
 */
export const keepsUnnoticed = (
  finding: Finding,
  {isMissedBreakRepair, mayBeMissedRepair}: ReturnType<typeof unnamedRepairs>
): boolean => {
  if (!isUnnoticed(finding)) return false;

  const isMissed = isMissedRepair(finding, {
    isMissedBreakRepair,
    mayBeMissedRepair,
  });

  if (isMissed)
    reopenUnnoticed(finding, 'it may be a repair that did not hold');

  return !isMissed;
};

/**
 * The findings a review of an audit's fix answered about: those it returned, and
 * each one already open that it says the fix broke, which it does not return.
 */
export const answeredFindings = (
  found: readonly Finding[],
  earlier: ReadonlySet<Finding>
): Finding[] => [
  ...new Set([
    ...found,
    ...[...earlier].filter(
      ({outcome, workedBefore}) => outcome === 'open' && workedBefore === true
    ),
  ]),
];

/**
 * Takes back the earlier findings' `worked_before` answers and returns those
 * findings, so that only what the next review says is read after it.
 */
export const beforeFixReview = ({
  state,
}: Pick<FlowContext, 'state'>): ReadonlySet<Finding> => {
  for (const finding of state.findings) delete finding.workedBefore;

  return new Set(state.findings);
};

type FixReviewAnswer = {
  earlier: ReadonlySet<Finding>;
  found: readonly Finding[];
  /**
   * The review read the fix's commits alone and was asked what they broke, so a
   * new finding with no answer may name a break.
   */
  isEachAnswered: boolean;
  repairs: ReturnType<typeof unnamedRepairs>;
};

// Whether the specialist audit's fix review says the fix broke `finding`.
const isMinorBreak = (
  finding: Finding,
  {earlier, isEachAnswered, repairs}: Omit<FixReviewAnswer, 'found'>
): boolean => {
  const isNew = !earlier.has(finding);

  return (
    isBreak(finding, isNew && isEachAnswered) ||
    (isNew && repairs.isMissedBreakRepair(finding))
  );
};

type BreakAnswer = {
  /** It may be a repair that did not hold (`isMissedRepair`). */
  isMissed: boolean;
  isNew: boolean;
};

// The breaks the security handling held, each with what its review said: a later
// refute can end the hold, after that review's answers are gone.
const heldBreaks = new WeakMap<Finding, BreakAnswer>();

const isUnsettledMinor = (context: FlowContext, finding: Finding): boolean =>
  finding.outcome === 'open' &&
  finding.file !== PR_BODY_FILE &&
  !isCriticalOrMajor(finding) &&
  !isAcceptedFinding(settlingAccepts(context.state), finding);

const settleBreak = (
  context: FlowContext,
  finding: Finding,
  {isMissed, isNew}: BreakAnswer
): void => {
  heldBreaks.delete(finding);
  // An ended hold leaves its mark behind, which the rules below read.
  markRunSecurity(
    [finding],
    runSecuritySet(context.state.findings, recordedAccepts(context.state))
  );

  // No check of the brief has read what this review claims a new finding
  // breaks, unless one admitted it. A finding already marked a break keeps its
  // claim and that claim's mark. One whose check never answered is kept for the
  // next run to ask.
  if (
    isNew &&
    finding.admittedAs !== 'requirement' &&
    finding.admittedAs !== 'fix-break' &&
    finding.isRequirementUnchecked !== true
  ) {
    delete finding.requirement;
  }

  const note = finding.unnoticedNote;

  if (
    note !== undefined &&
    !isMissed &&
    !finding.isSecurity &&
    !isSecurityCategory(finding) &&
    finding.requirement === undefined
  ) {
    recordReviewed(finding, {note, tag: REASON_TAGS.unnoticed});
  } else if (isHarmless(finding) && !mayBreakRequirement(finding, {isNew})) {
    recordHarmlessBreak(finding);
  } else markFixBreak(finding);
};

/**
 * The breaks whose hold has ended, which `settleHeldBreaks` settles next. A
 * held break got no check of the brief, and settling drops or hides a claim no
 * check was asked about, so the caller checks these first.
 */
export const releasedBreaksToCheck = (context: FlowContext): Finding[] =>
  context.state.findings.filter(
    (finding) =>
      heldBreaks.has(finding) &&
      isUnsettledMinor(context, finding) &&
      !isSecurityHeld(context, finding)
  );

/** Settles each break held as security that nothing holds any longer. */
export const settleHeldBreaks = (context: FlowContext): void => {
  for (const finding of context.state.findings) {
    const held = heldBreaks.get(finding);

    if (
      held !== undefined &&
      isUnsettledMinor(context, finding) &&
      !isSecurityHeld(context, finding)
    ) {
      settleBreak(context, finding, held);
    }
  }
};

/**
 * The breaks `settleMinorBreaks` settles, whose stated requirement the brief has
 * to confirm before it does.
 */
export const minorBreaksToCheck = (
  context: FlowContext,
  {found, ...answer}: FixReviewAnswer
): Finding[] => {
  const {earlier, repairs} = answer;

  return answeredFindings(found, earlier).filter((finding) => {
    const isKept = !earlier.has(finding) && keepsUnnoticed(finding, repairs);

    return (
      !isKept &&
      isUnsettledMinor(context, finding) &&
      isMinorBreak(finding, answer)
    );
  });
};

/**
 * Settles each open Minor a fix review of the specialist audit says the fix
 * broke, by the rule at the top of this file. Its Critical and Major breaks take
 * the challengers and the judge, as any other does, and a Minor held as security
 * keeps the security handling until nothing holds it (`settleHeldBreaks`).
 */
export const settleMinorBreaks = (
  context: FlowContext,
  answer: FixReviewAnswer
): void => {
  const {earlier, repairs} = answer;

  for (const finding of minorBreaksToCheck(context, answer)) {
    const isNew = !earlier.has(finding);
    const answered = {
      isMissed: isNew && isMissedRepair(finding, repairs),
      isNew,
    };

    if (isSecurityHeld(context, finding)) heldBreaks.set(finding, answered);
    else settleBreak(context, finding, answered);
  }
};
