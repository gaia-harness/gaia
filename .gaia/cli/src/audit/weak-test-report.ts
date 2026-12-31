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
 * Lists the weak test `entry` reports on as still weak, with the review's reason.
 * Returns what a finding `entry` becomes keeps, so that repairing it can take the
 * mark back (`restoreRepairedWeakTests`).
 */
const recordStillWeak = (
  {findings}: Pick<AuditState, 'findings'>,
  entry: Record<string, unknown>
): Finding['weakTestBehind'] => {
  const finding = findings.find(
    ({id, source}) => id === entry.id && isWeakTest({source})
  );

  if (finding === undefined) return undefined;

  // This one says the test itself is still weak, which no other repair answers.
  if (isWeakTestReport(entry)) {
    for (const other of findings) {
      if (other.weakTestBehind?.id === finding.id) delete other.weakTestBehind;
    }
  }

  if (finding.outcome !== 'fixed') return undefined;

  const behind = {
    failureScenario: finding.failureScenario,
    id: finding.id,
  };

  // The row is published, so a security entry's words stay off it.
  if (entry.security !== true && !isSecurityCategory(entry)) {
    finding.failureScenario =
      [entry.failure_scenario, entry.summary]
        .map(stringOrEmpty)
        .find((text) => text.trim() !== '') ?? finding.failureScenario;
  }

  recordReviewed(finding, {note: NOT_HELD_NOTE, tag: REASON_TAGS.anotherRun});

  return behind;
};

/** What a finding made of an entry keeps of the weak test that entry reports on. */
export type WeakTestMarks = Map<object, Pick<Finding, 'weakTestBehind'>>;

/**
 * Takes what a fix review's `entry` says of a weak test, and returns whether
 * the entry is also a finding of its own.
 */
export const takeWeakTestReport = (
  state: Pick<AuditState, 'findings'>,
  {entry, marks}: {entry: Record<string, unknown>; marks: WeakTestMarks}
): boolean => {
  // Whatever else it names, one that does not say the fix worked says the weak
  // test it is filed under is still weak.
  if (entry.worked_before !== true) {
    const behind = recordStillWeak(state, entry);

    if (behind !== undefined) marks.set(entry, {weakTestBehind: behind});
  }

  return !isWeakTestReport(entry);
};

/**
 * Sets back to fixed each weak test listed as still weak beside a finding of its
 * own that a later fix repaired.
 */
export const restoreRepairedWeakTests = ({
  findings,
}: Pick<AuditState, 'findings'>): void => {
  for (const {outcome, weakTestBehind} of findings) {
    const weak = findings.find(
      ({id, source}) => id === weakTestBehind?.id && isWeakTest({source})
    );

    if (outcome === 'fixed' && weak?.outcome === 'recorded') {
      weak.outcome = 'fixed';
      weak.failureScenario =
        weakTestBehind?.failureScenario ?? weak.failureScenario;
      weak.notes = weak.notes.filter((note) => note !== NOT_HELD_NOTE);
      delete weak.recordedTag;
    }
  }
};
