/** What the run prints for the person at the terminal before the offer and verdict lines. */
import type {AuditSummary} from './comment.js';
import {exemptedLine} from './exempted-files.js';
import {droppedFixLines} from './fix-patch.js';
import {isRecordedPreexisting} from './security-record.js';
import type {AuditState, Finding} from './state.js';

/**
 * How many security findings the run recorded, since the merge base already has
 * them, and the local file with their detail and proof: a clean verdict would
 * otherwise hide that a person still has them to rule on.
 */
const preexistingLine = (
  findings: readonly Finding[],
  securityRecord: string | undefined
): string | undefined => {
  const count = findings.filter(isRecordedPreexisting).length;

  if (count === 0 || securityRecord === undefined) return undefined;

  return `${count} security ${count === 1 ? 'finding' : 'findings'} the merge base already has, recorded and not fixed: ${securityRecord}`;
};

export const closingLines = (
  state: AuditState,
  summary: AuditSummary,
  securityRecord: string | undefined
): string[] =>
  [
    preexistingLine(state.findings, securityRecord),
    ...droppedFixLines(state),
    exemptedLine(summary),
  ].filter((line) => line !== undefined);
