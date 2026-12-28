/**
 * The body of the audit's review from its post until the summary replaces it.
 * It holds the findings as they stand before any fix, and nothing a tool takes
 * for a summary or a verdict: no summary marker, no span and no finding line.
 */
import {findingRow, refutationNote, rowSection} from './comment-finding-row.js';
import {listAnd, plural} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import type {Finding} from './state.js';
import {severities} from './state.js';

/** `hiddenCount`: the security findings, which only the local record shows. */
export const renderEarlyBody = ({
  findings,
  hiddenCount,
  models,
  ...rowContext
}: Pick<AuditSummary, 'links' | 'tier'> & {
  findings: readonly Finding[];
  hiddenCount: number;
  models: readonly string[];
}): string => {
  const by = models.length > 0 ? ` with ${listAnd(models)}` : '';
  const hidden =
    hiddenCount === 0 ? '' : ` Security findings, not shown: ${hiddenCount}.`;
  const rows = severities.flatMap((severity) =>
    findings
      .filter((finding) => finding.severity === severity)
      .flatMap((finding) =>
        findingRow(
          rowContext,
          finding,
          finding.outcome === 'refuted' || finding.outcome === 'disputed' ?
            {note: refutationNote(finding)}
          : {}
        )
      )
  );

  return rowSection(
    `**GAIA audit findings, not final.** The audit found ${plural(findings.length, 'finding')}${by}.${hidden}`,
    rows
  )
    .join('\n')
    .trimEnd();
};
