/** The summary's lists of the findings the run closed: those it fixed, and those that are no defect. */
import {isDetailCut} from '../residue/left-row.js';
import {findingsEnding} from './accept-defects.js';
import {standingDefects} from './comment-accepted.js';
import {findingRow, refutationNote, rowSection} from './comment-finding-row.js';
import {plural} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import {fixedText} from './finding-threads-text.js';
import type {Finding} from './state.js';

// The findings of `outcomes`, less those a run's stop or an earlier accept
// lists.
const closedAs = (
  summary: AuditSummary,
  outcomes: readonly Finding['outcome'][]
): Finding[] => {
  const stopping = new Set(summary.stoppingFindings.map(({id}) => id));

  return summary.findings.filter(
    (finding) =>
      outcomes.includes(finding.outcome) &&
      !finding.isSecurity &&
      finding.echoedAccept === undefined &&
      !stopping.has(finding.id)
  );
};

/** The fixed findings, in one collapsed group. No row carries a debt key or a reason tag, so no reader takes one for open. */
export const fixedSection = (summary: AuditSummary): string[] => {
  const fixed = closedAs(summary, ['fixed']);

  if (fixed.length === 0) return [];

  return [
    `<details><summary>Fixed: ${plural(fixed.length, 'finding')}</summary>`,
    '',
    ...fixed.flatMap((finding) =>
      findingRow(summary, finding, {
        isBare: isDetailCut(summary.links, 'fixed'),
        ...(finding.fixCommit !== undefined && {
          note: fixedText(finding.fixCommit),
        }),
      })
    ),
    '',
    '</details>',
    '',
  ];
};

/**
 * The findings closed as not a defect, with who or what refuted each and why.
 * A clean run lists one a person accepted as kept, since its refutation may
 * rest on the accept.
 */
export const refutedSection = (summary: AuditSummary): string[] => {
  const kept = new Set(
    summary.verdict === 'clean' ?
      standingDefects(summary).flatMap((defect) =>
        findingsEnding(defect, summary.findings)
      )
    : []
  );

  return rowSection(
    '### Refuted',
    closedAs(summary, ['disputed', 'refuted'])
      .filter((finding) => finding.outcome === 'disputed' || !kept.has(finding))
      .flatMap((finding) =>
        findingRow(summary, finding, {
          isBare: isDetailCut(summary.links, 'declined'),
          note: refutationNote(finding),
        })
      )
  );
};
