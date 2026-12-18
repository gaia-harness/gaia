/**
 * The audit comment's lists of findings that still need a person: a stopped
 * run's blocking requirement questions and unfixed findings, and the refuted
 * and disputed findings, with who or what refuted each and why.
 */
import {
  leadRowLines,
  leftRowLines,
  unsettledTail,
} from '../residue/leftovers.js';
import {findingLocation} from './challenge.js';
import {
  asSentenceEnd,
  codeSpan,
  firstSentence,
  listText,
  rowLocation,
} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import {unsettledQuestion} from './finding-notes.js';
import type {RecordFinding} from './record.js';
import type {Finding} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE} from './state.js';

/** One finding's row in the comment's lists, ending in `tail`; a Minor shows no severity. */
const findingRow = (
  finding: Pick<Finding, 'file' | 'line' | 'severity' | 'summary'>,
  tail: string,
  isFolded: boolean
): string[] => {
  const severity = isCriticalOrMajor(finding) ? `**${finding.severity}** ` : '';

  return leadRowLines({
    head: `- ${severity}${codeSpan(rowLocation(finding).replaceAll(/\s+/g, ' ').trim())}`,
    isFolded,
    summary: listText(finding.summary),
    tail,
  });
};

// The outcomes a clean run settles into residuals
// (`leftover-settle.ts`); on any other verdict they are listed as unfixed.
export const unfixedOutcomes: ReadonlySet<Finding['outcome']> = new Set([
  'open',
  'polish',
  'protected',
  'recorded',
  'scope-exceeded',
]);

// A clean run republished as parked has already settled its findings into
// residuals, which the comment lists below.
const isAcceptedResidual = (summary: AuditSummary, finding: Finding): boolean =>
  summary.leftovers.some(
    (leftover) =>
      leftover.class === `audit-${finding.outcome}` &&
      `${leftover.path}:${leftover.line}` === rowLocation(finding) &&
      leftover.summary === finding.summary
  );

// A requirement conflict still open on a Critical or Major blocks the merge
// whether or not the park named it, so it is read from the findings too.
const isBlocking = (finding: Finding, stopping: ReadonlySet<string>): boolean =>
  stopping.has(finding.id) ||
  (finding.challenger === 'requirement-conflict' &&
    finding.outcome === 'open' &&
    isCriticalOrMajor(finding));

// A non-security blocking finding with a question gets a row under the open
// requirement questions; a requirement conflict gets one without.
const hasQuestionRow = (
  finding: Finding,
  stopping: ReadonlySet<string>
): boolean =>
  !finding.isSecurity &&
  isBlocking(finding, stopping) &&
  (finding.question !== undefined ||
    finding.challenger === 'requirement-conflict');

/**
 * A stopped run's unfixed findings, less `quoted` (the ones a park block
 * quotes), any already listed as a residual, and any with a row
 * under the open requirement questions.
 */
export const unfixedSection = (
  summary: AuditSummary,
  quoted: readonly Pick<Finding, 'id'>[]
): string[] => {
  const quotedIds = new Set(quoted.map(({id}) => id));
  const stopping = new Set(summary.stoppingFindings.map(({id}) => id));
  const rows = summary.findings
    .filter(
      (finding) =>
        !finding.isSecurity &&
        unfixedOutcomes.has(finding.outcome) &&
        !quotedIds.has(finding.id) &&
        !hasQuestionRow(finding, stopping) &&
        !isAcceptedResidual(summary, finding)
    )
    .flatMap((finding) =>
      findingRow(
        finding,
        unsettledTail(
          unsettledQuestion(finding) === undefined ? undefined : (
            listText(unsettledQuestion(finding) ?? '')
          )
        ),
        true
      )
    );

  return rows.length === 0 ? [] : ['### Unfixed', '', ...rows, ''];
};

/**
 * A clean run's findings on the pull request's description, this run's and
 * the ones in `carried`, every finding a narrow run carried from an earlier
 * run.
 */
export const descriptionFindings = (
  summary: AuditSummary,
  carried: readonly RecordFinding[]
): (Finding | RecordFinding)[] =>
  [
    ...summary.findings.filter((finding) => !finding.isSecurity),
    ...carried,
  ].filter(
    (finding) =>
      finding.file === PR_BODY_FILE &&
      finding.outcome !== undefined &&
      unfixedOutcomes.has(finding.outcome)
  );

/**
 * The section listing `descriptionFindings`. No fix stage edits the
 * description and the merge leaves them in no code, so the left list skips
 * them, but a person still has to read them before the description becomes
 * the squash message.
 */
export const descriptionSection = (
  summary: AuditSummary,
  carried: readonly RecordFinding[]
): string[] => {
  const rows = descriptionFindings(summary, carried).flatMap((finding) =>
    leftRowLines({
      impact:
        'failureScenario' in finding ?
          finding.failureScenario
        : finding.failure_scenario,
      location: rowLocation(finding),
      severity: finding.severity,
      summary: finding.summary,
    })
  );

  return rows.length === 0 ?
      []
    : ['### In the pull request description', '', ...rows, ''];
};

const SECURITY_QUESTION_LINE =
  '- A security finding raised a requirement question (recorded locally).';

// A conflict that stated no question still shows what it is about, since the
// finding is kept out of Unfixed; a stopping finding's text is already quoted
// in the park block.
const questionText = (
  finding: Finding,
  stopping: ReadonlySet<string>
): string =>
  listText(finding.question ?? '') ||
  (stopping.has(finding.id) ? 'no question stated' : (
    `no question stated (${firstSentence(listText(finding.summary))})`
  ));

/**
 * Whether a diverted security finding raised a requirement question. Its
 * details never reach the comment, whatever the verdict.
 */
export const hasSecurityQuestion = (summary: AuditSummary): boolean => {
  const stopping = new Set(summary.stoppingFindings.map(({id}) => id));

  // A carried question stays silent when only the shared-file rule marks its
  // finding security: it was asked of a finding no one flagged. One a review
  // flags security this run is noted.
  return summary.findings.some(
    (finding) =>
      finding.isSecurity &&
      ((finding.question !== undefined &&
        (finding.isQuestionCarried !== true ||
          finding.isFlaggedSecurity === true)) ||
        (isBlocking(finding, stopping) &&
          finding.challenger === 'requirement-conflict'))
  );
};

/** The note a clean run shows for a security finding's requirement question. */
export const SECURITY_QUESTION_NOTE =
  'A security finding raised a requirement question (recorded locally).';

/** The requirement questions a park stopped on, each row the question alone when one was stated. */
export const blockingQuestionsSection = (summary: AuditSummary): string[] => {
  const stopping = new Set(summary.stoppingFindings.map(({id}) => id));
  const items = summary.findings
    .filter(
      (finding) => !finding.isSecurity && hasQuestionRow(finding, stopping)
    )
    .map(
      (finding) =>
        `- ${codeSpan(listText(findingLocation(finding)))}: ${questionText(finding, stopping)}`
    );

  if (hasSecurityQuestion(summary)) items.push(SECURITY_QUESTION_LINE);

  return items.length === 0 ?
      []
    : ['### Open requirement questions', '', ...items, ''];
};

/**
 * The findings an earlier accept settled through its echoed key though their
 * summary differs, each beside the accepted summary, so a wrong echo is seen.
 */
export const echoedAcceptSection = (findings: readonly Finding[]): string[] => {
  const rows = findings.flatMap(({echoedAccept, ...finding}) =>
    echoedAccept === undefined || finding.isSecurity ?
      []
    : findingRow(
        finding,
        ` Accepted as: ${asSentenceEnd(listText(echoedAccept))}`,
        false
      )
  );

  return rows.length === 0 ?
      []
    : ['### Settled by an earlier accept', '', ...rows, ''];
};

/**
 * The refuted findings, and the disputed ones the requirements contradict,
 * each with who or what refuted it and why.
 */
export const refutedSection = (findings: readonly Finding[]): string[] => {
  const rows = findings
    .filter(
      (finding) =>
        (finding.outcome === 'refuted' || finding.outcome === 'disputed') &&
        !finding.isSecurity
    )
    .flatMap((finding) =>
      findingRow(
        finding,
        ` ${finding.refutation?.by ?? (finding.outcome === 'disputed' ? 'Requirements' : 'Challenger')}: ${asSentenceEnd(firstSentence(listText(finding.refutation?.reason ?? '')) || 'no reason recorded')}`,
        false
      )
    );

  return rows.length === 0 ? [] : ['### Refuted', '', ...rows, ''];
};
