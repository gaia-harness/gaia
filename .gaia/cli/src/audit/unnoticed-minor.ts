/**
 * A Minor the audit lists and never fixes: the review that raised it says why no
 * user would notice it, and which stated requirement comes nearest without being
 * broken (`record-only.md`). Its reason tag is the mark every later step, and a
 * later run, reads.
 */
import {RE_REPORTED_NOTE} from './finding-notes.js';
import {REASON_TAGS} from './reason-tags.js';
import type {Finding} from './state.js';
import {PR_BODY_FILE} from './state.js';
import {isSecurityCategory, stringOrEmpty} from './step-helpers.js';

const isNamedMinor = ({severity}: Record<string, unknown>): boolean =>
  typeof severity === 'string' && severity.toLowerCase() === 'minor';

const answersOf = (
  entry: Record<string, unknown>
): undefined | {because: string; requirement: string} => {
  const because = stringOrEmpty(entry.unnoticed_because).trim();
  const requirement = stringOrEmpty(entry.nearest_requirement).trim();

  return because === '' || requirement === '' ?
      undefined
    : {because, requirement};
};

/** Whether `finding` is a Minor recorded because no user would notice it. */
export const isUnnoticed = ({recordedTag}: Pick<Finding, 'recordedTag'>) =>
  recordedTag === REASON_TAGS.unnoticed;

/**
 * Records `finding`, which the review's `entry` raised or reported again, when
 * the entry shows that no user would notice it and that it breaks no stated
 * requirement. Any doubt
 * leaves it open: a missing answer, a requirement the entry names even
 * wrongly, a security category or a security mark, so call it once the run's
 * marks are set. When only the mark stops it, the note is kept on the finding:
 * once the mark goes, a break of the audit's own fix is recorded by it, and any
 * other such Minor stays open for a fix.
 */
export const recordUnnoticed = (
  finding: Finding,
  entry: Record<string, unknown>
): void => {
  const answers = answersOf(entry);

  if (
    answers === undefined ||
    !isNamedMinor(entry) ||
    finding.outcome !== 'open' ||
    isSecurityCategory(entry) ||
    finding.file === PR_BODY_FILE ||
    (entry.requirement !== undefined && entry.requirement !== null)
  ) {
    return;
  }

  const note = `recorded, not fixed: no user would notice it (${answers.because}); nearest requirement: ${answers.requirement}`;

  if (finding.isSecurity) {
    finding.unnoticedNote = note;

    return;
  }

  finding.outcome = 'recorded';
  finding.recordedTag = REASON_TAGS.unnoticed;
  finding.notes.push(note);
};

/**
 * Replaces the kept note with what a re-report's `entry` says. The finding takes
 * no new note in three cases. It is not held as security: `recordUnnoticed`
 * would record it. The entry names another file: it describes another place. Its
 * fix did not hold: it is repaired again.
 */
export const retakeNote = (
  finding: Finding,
  entry: Record<string, unknown>,
  isElsewhere: boolean
): void => {
  delete finding.unnoticedNote;

  if (
    !isElsewhere &&
    finding.isSecurity &&
    !finding.notes.includes(RE_REPORTED_NOTE)
  ) {
    recordUnnoticed(finding, entry);
  }
};

/** Gives a finding `recordUnnoticed` recorded back to the fix, saying `why`. */
export const reopenUnnoticed = (finding: Finding, why: string): void => {
  finding.outcome = 'open';
  delete finding.recordedTag;
  finding.notes.push(`${why}: open again`);
};
