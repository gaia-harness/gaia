/** What the run prints for the person at the terminal before the verdict line. */
import type {AuditSummary} from './comment.js';
import type {Effects} from './effects.js';
import {exemptedLine} from './exempted-files.js';
import {draftLine} from './fix-draft.js';
import {droppedFixLines} from './fix-patch.js';
import {preexistingLine} from './security-record.js';
import type {AuditState, RecordVerdict} from './state.js';
import {stopLine} from './stop-rule.js';
import {owedSuiteLine} from './suite-owed.js';

/** The offer line a default audit prints before its verdict line. */
export const offerLine = (state: AuditState): string | undefined => {
  const signal = state.specialistAuditSignal;

  if (state.route !== 'default' || signal === undefined) return undefined;

  return signal.isFired ?
      `specialist audit offered: ${signal.reasons.join('; ')}`
    : 'specialist audit not offered';
};

export const closingLines = (
  run: {effects: Effects; mainRoot: string; pr: number; root: string},
  state: AuditState,
  {
    movedAside,
    securityRecord,
    summary,
    verdict,
  }: {
    movedAside: string | undefined;
    securityRecord: string | undefined;
    summary: AuditSummary;
    /** The verdict as published, which can differ from the one in `summary`. */
    verdict: 'publish-failed' | RecordVerdict;
  }
): string[] =>
  [
    preexistingLine(run, state, securityRecord),
    ...droppedFixLines(state),
    exemptedLine(summary),
    owedSuiteLine(run, state),
    movedAside,
    draftLine(state, verdict),
    stopLine(run, run.pr),
    offerLine(state),
  ].filter((line) => line !== undefined);
