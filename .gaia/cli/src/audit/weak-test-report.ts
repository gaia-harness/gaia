/** What a fix review says of a weak test's fix. */
import {recordReviewed} from './fix-breaks.js';
import {namedSeverity} from './named-severity.js';
import {isGradedNote} from './note-finding.js';
import {REASON_TAGS} from './reason-tags.js';
import type {AuditState} from './state.js';
import {isWeakTest, TEST_VALUE_SOURCE} from './state.js';
import {isSecurityCategory, stringOrEmpty} from './step-helpers.js';

/**
 * Whether a fix review's `entry` only says that a weak test's fix did not hold.
 * The review is handed those fixes to know they were asked for; a repair round
 * for this one would be a round a weak test started. An entry that names a
 * break, a security defect, a broken requirement or a severity that does not
 * read as Minor or Note is a finding of its own.
 */
export const isWeakTestReport = (entry: Record<string, unknown>): boolean =>
  typeof entry.id === 'string' &&
  entry.id.startsWith(`${TEST_VALUE_SOURCE}#`) &&
  entry.worked_before !== true &&
  entry.security !== true &&
  !isSecurityCategory(entry) &&
  (entry.requirement === undefined || entry.requirement === null) &&
  (isGradedNote(entry) || namedSeverity(entry.severity) === 'Minor');

/** Lists the weak test `entry` reports on as still weak, with the review's reason. */
export const recordStillWeak = (
  {findings}: Pick<AuditState, 'findings'>,
  entry: Record<string, unknown>
): void => {
  const finding = findings.find(
    ({id, outcome, source}) =>
      id === entry.id && outcome === 'fixed' && isWeakTest({source})
  );

  if (finding === undefined) return;

  // The row is published, so a security entry's words stay off it.
  if (entry.security !== true && !isSecurityCategory(entry)) {
    finding.failureScenario =
      [entry.failure_scenario, entry.summary]
        .map(stringOrEmpty)
        .find((text) => text.trim() !== '') ?? finding.failureScenario;
  }

  recordReviewed(finding, {
    note: "the review of the audit's fix says it did not hold: recorded, not repaired",
    tag: REASON_TAGS.anotherRun,
  });
};
