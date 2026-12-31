/** What a fix review says of a weak test's fix. */
import {recordReviewed} from './fix-breaks.js';
import {namedSeverity} from './named-severity.js';
import {isGradedNote} from './note-finding.js';
import {REASON_TAGS} from './reason-tags.js';
import type {AuditState, Finding} from './state.js';
import {isWeakTest, TEST_VALUE_SOURCE} from './state.js';
import {isSecurityCategory, stringOrEmpty} from './step-helpers.js';

/**
 * Whether a fix review's `entry` only says that a weak test's fix did not hold.
 * The review is handed those fixes to know they were asked for; a repair round
 * for this one would be a round a weak test started. An entry that names a
 * break, a security defect, a broken requirement or a severity that does not
 * read as Minor or Note is a finding of its own.
 */
const isWeakTestReport = (entry: Record<string, unknown>): boolean =>
  typeof entry.id === 'string' &&
  entry.id.startsWith(`${TEST_VALUE_SOURCE}#`) &&
  entry.worked_before !== true &&
  entry.security !== true &&
  !isSecurityCategory(entry) &&
  (entry.requirement === undefined || entry.requirement === null) &&
  (isGradedNote(entry) || namedSeverity(entry.severity) === 'Minor');

const NOT_HELD_NOTE =
  "the review of the audit's fix says it did not hold: recorded, not repaired";

/**
 * What a finding made of an entry keeps of the weak test that entry reports on.
 * An entry that only says a test is still weak becomes no finding, and is kept
 * with nothing in it: its reason stands when a later entry of the same answer
 * becomes a finding on that test.
 */
export type WeakTestMarks = Map<object, Pick<Finding, 'weakTestBehind'>>;

const reasonOf = (entry: Record<string, unknown>): string | undefined =>
  [entry.failure_scenario, entry.summary]
    .map(stringOrEmpty)
    .find((text) => text.trim() !== '');

/**
 * Lists the weak test `entry` reports on as still weak, with the review's reason.
 * Returns what a finding `entry` becomes keeps, so that repairing it can take the
 * mark back (`restoreRepairedWeakTests`).
 */
const recordStillWeak = (
  {findings}: Pick<AuditState, 'findings'>,
  {entry, marks}: {entry: Record<string, unknown>; marks: WeakTestMarks}
): Finding['weakTestBehind'] => {
  const finding = findings.find(
    ({id, source}) => id === entry.id && isWeakTest({source})
  );

  if (finding === undefined) return undefined;

  // This one says the test itself is still weak, which no other repair answers.
  // `marks` holds those of this answer's entries, not yet in `findings`.
  if (isWeakTestReport(entry)) {
    for (const other of [...findings, ...marks.values()]) {
      if (other.weakTestBehind?.id === finding.id) delete other.weakTestBehind;
    }
  }

  // The row is published, so a security entry's words stay off it.
  const reason =
    entry.security === true || isSecurityCategory(entry) ?
      undefined
    : reasonOf(entry);

  // An earlier report moved it, so what this one becomes has to be fixed too.
  if (finding.outcome !== 'fixed') {
    // The later review's reason replaces one a repair may since have answered.
    // A plain report's reason stands against a finding of the same answer.
    const isReasonHeld =
      !isWeakTestReport(entry) &&
      [...marks.keys()].some((key) => {
        const other = key as Record<string, unknown>;

        return (
          other.id === entry.id &&
          isWeakTestReport(other) &&
          reasonOf(other) !== undefined
        );
      });

    if (finding.notes.includes(NOT_HELD_NOTE) && !isReasonHeld) {
      finding.failureScenario = reason ?? finding.failureScenario;
    }

    return [...findings, ...marks.values()].find(
      ({weakTestBehind}) => weakTestBehind?.id === finding.id
    )?.weakTestBehind;
  }

  const behind = {
    failureScenario: finding.failureScenario,
    id: finding.id,
  };

  finding.failureScenario = reason ?? finding.failureScenario;

  recordReviewed(finding, {note: NOT_HELD_NOTE, tag: REASON_TAGS.anotherRun});

  return behind;
};

/**
 * Takes what a fix review's `entry` says of a weak test, and returns whether
 * the entry is also a finding of its own.
 */
export const takeWeakTestReport = (
  state: Pick<AuditState, 'findings'>,
  {entry, marks}: {entry: Record<string, unknown>; marks: WeakTestMarks}
): boolean => {
  // Any report but a break says the weak test it is filed under is still weak.
  if (entry.worked_before !== true) {
    const behind = recordStillWeak(state, {entry, marks});

    // A plain report is kept with no mark, so no later finding's repair takes it
    // back.
    if (isWeakTestReport(entry)) marks.set(entry, {});
    else if (behind !== undefined) marks.set(entry, {weakTestBehind: behind});
  }

  return !isWeakTestReport(entry);
};

/**
 * Sets back to fixed each weak test listed as still weak beside findings of its
 * own that later fixes repaired, every one of them.
 */
export const restoreRepairedWeakTests = ({
  findings,
}: Pick<AuditState, 'findings'>): void => {
  for (const weak of findings) {
    const beside = findings.filter(
      ({weakTestBehind}) => weakTestBehind?.id === weak.id
    );

    if (
      isWeakTest(weak) &&
      weak.outcome === 'recorded' &&
      beside.length > 0 &&
      beside.every(({outcome}) => outcome === 'fixed')
    ) {
      weak.outcome = 'fixed';
      weak.failureScenario =
        beside[0]?.weakTestBehind?.failureScenario ?? weak.failureScenario;
      weak.notes = weak.notes.filter((note) => note !== NOT_HELD_NOTE);
      delete weak.recordedTag;
    }
  }
};
