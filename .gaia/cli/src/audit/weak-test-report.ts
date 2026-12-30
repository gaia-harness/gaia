/** A weak test's fix: whether one is in hand, and what a fix review says of it. */
import {namedSeverity} from './named-severity.js';
import {isGradedNote} from './note-finding.js';
import {isWeakTest, TEST_VALUE_SOURCE} from './state.js';
import type {Finding} from './state.js';

/** Whether a weak test is still waiting on the fix round in hand. */
export const hasOpenWeakTest = ({
  findings,
}: {
  findings: readonly Finding[];
}): boolean =>
  findings.some((finding) => finding.outcome === 'open' && isWeakTest(finding));

/**
 * Whether a fix review's `entry` only says that a weak test's fix did not hold.
 * The review is handed those fixes to know they were asked for; the test judge
 * reads the test again, so its answer counts, and a repair round for this one
 * would be a round a weak test started. An entry that names a break, a security
 * defect, a broken requirement or a severity that does not read as Minor or
 * Note is a finding of its own.
 */
export const isWeakTestReport = (entry: Record<string, unknown>): boolean =>
  typeof entry.id === 'string' &&
  entry.id.startsWith(`${TEST_VALUE_SOURCE}#`) &&
  entry.worked_before !== true &&
  entry.security !== true &&
  (entry.requirement === undefined || entry.requirement === null) &&
  (isGradedNote(entry) || namedSeverity(entry.severity) === 'Minor');
