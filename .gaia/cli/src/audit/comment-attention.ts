/**
 * The audit comment's lists of findings that still need a person: a park's
 * blocking requirement questions and unfixed findings, and the findings a
 * challenger refuted with its reason.
 */
import {leadRowLines, unsettledTail} from '../residue/leftovers.js';
import {findingLocation, verdictDetail} from './challenge.js';
import {asSentenceEnd, cell, codeSpan} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import type {Finding} from './state.js';

const findingRow = (
  finding: Finding,
  tail: string,
  isFolded: boolean
): string[] =>
  leadRowLines({
    head: `- **${finding.severity}** ${codeSpan(cell(findingLocation(finding)))}`,
    isFolded,
    summary: cell(finding.summary),
    tail,
  });

// The outcomes a clean run settles into accepted residuals
// (`leftover-settle.ts`); on any other verdict they are listed as unfixed.
const unfixedOutcomes: ReadonlySet<Finding['outcome']> = new Set([
  'open',
  'polish',
  'protected',
  'recorded',
]);

/** A stopped run's unfixed findings, less the ones the park block quotes. */
export const unfixedSection = (summary: AuditSummary): string[] => {
  const stopping = new Set(summary.stoppingFindings.map(({id}) => id));
  const rows = summary.findings
    .filter(
      (finding) =>
        !finding.isSecurity &&
        unfixedOutcomes.has(finding.outcome) &&
        !stopping.has(finding.id)
    )
    .flatMap((finding) =>
      findingRow(
        finding,
        unsettledTail(
          finding.question === undefined ? undefined : cell(finding.question)
        ),
        true
      )
    );

  return rows.length === 0 ? [] : ['### Unfixed', '', ...rows, ''];
};

const SECURITY_QUESTION_LINE =
  '- A security finding raised a requirement question (recorded locally).';

/** The requirement questions a park stopped on, the question alone. */
export const blockingQuestionsSection = (summary: AuditSummary): string[] => {
  let hasSecurityQuestion = false;
  const items: string[] = [];

  for (const finding of summary.stoppingFindings) {
    if (finding.question !== undefined && finding.isSecurity) {
      hasSecurityQuestion = true;
    } else if (finding.question !== undefined) {
      items.push(
        `- ${codeSpan(cell(findingLocation(finding)))}: ${cell(finding.question)}`
      );
    }
  }

  if (hasSecurityQuestion) items.push(SECURITY_QUESTION_LINE);

  return items.length === 0 ?
      []
    : ['### Open requirement questions', '', ...items, ''];
};

// A challenger's verdict line opens with its keyword, `REFUTED: <reason>`;
// a line with no colon carries no reason.
const challengerReason = (finding: Finding): string => {
  const text = finding.challengerText ?? '';
  const reason = text.includes(':') ? verdictDetail(text) : '';

  return reason === '' ? 'no reason recorded' : cell(reason);
};

export const refutedSection = (findings: readonly Finding[]): string[] => {
  const rows = findings
    .filter((finding) => finding.outcome === 'refuted' && !finding.isSecurity)
    .flatMap((finding) =>
      findingRow(
        finding,
        ` Challenger: ${asSentenceEnd(challengerReason(finding))}`,
        false
      )
    );

  return rows.length === 0 ? [] : ['### Refuted', '', ...rows, ''];
};
