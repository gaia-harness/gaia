/**
 * The audit comment's lists of findings that still need a person: a stopped
 * run's blocking requirement questions and unfixed findings, and the refuted
 * and disputed findings, with who or what refuted each and why.
 */
import {leftRowLines} from '../residue/left-row.js';
import type {LeftRow} from '../residue/left-row.js';
import {numberStopping} from './accept.js';
import {findingLocation} from './challenge.js';
import {
  asSentenceEnd,
  codeSpan,
  firstSentence,
  listText,
  rowLocation,
} from './comment-format.js';
import {findingLabel, rowLinks} from './comment-labels.js';
import type {AuditSummary} from './comment.js';
import {unsettledQuestion} from './finding-notes.js';
import {leftStandingTag} from './reason-tags.js';
import type {RecordFinding} from './record.js';
import type {Finding} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE} from './state.js';

/** One finding's row in the comment's lists, with its link and its label on a rerun. */
const findingRow = (
  summary: AuditSummary,
  finding: Pick<
    Finding,
    'failureScenario' | 'file' | 'id' | 'line' | 'severity' | 'summary'
  >,
  extra: Pick<LeftRow, 'note' | 'number' | 'question' | 'tag'> = {}
): string[] => {
  const label = findingLabel(summary, finding);

  return leftRowLines(
    {
      file: finding.file || '-',
      ...(finding.failureScenario === '' ?
        {}
      : {impact: finding.failureScenario}),
      ...(label === undefined ? {} : {label}),
      lines: [finding.line ?? 0],
      severity: finding.severity,
      summary: finding.summary,
      ...extra,
    },
    rowLinks(summary)
  );
};

// A Critical or Major row already ends in a blank line; one blank line closes
// the section either way.
const rowSection = (heading: string, rows: readonly string[]): string[] =>
  rows.length === 0 ?
    []
  : [heading, '', ...(rows.at(-1) === '' ? rows.slice(0, -1) : rows), ''];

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
const isListedResidual = (summary: AuditSummary, finding: Finding): boolean =>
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

// Why a blocking finding is still in the code, when its outcome says.
const blockingTag = ({outcome}: Finding): string | undefined => {
  if (outcome === 'scope-exceeded') {
    return 'The fix needs more files than the audit may change';
  }

  return outcome === 'protected' ?
      'The fix is in a file the audit may not change'
    : undefined;
};

/**
 * A stopped run's unfixed findings: the ones it stopped on under `Blocking the
 * merge`, then the rest under `Also unfixed`, less any already listed as a
 * residual and any with a row under the open requirement questions. An
 * unattended park with several numbers each blocking row, since an
 * `audit-accept` line takes the number.
 */
export const unfixedSections = (summary: AuditSummary): string[] => {
  // The stopping file's numbers, security findings included, so a row's
  // number is the one its `audit-accept` line takes.
  const stopping = new Map(
    numberStopping(summary.stoppingFindings).map(({id, number}) => [id, number])
  );
  const isNumbered = summary.isUnattended && stopping.size > 1;
  const unfixed = summary.findings.filter(
    (finding) =>
      !finding.isSecurity &&
      unfixedOutcomes.has(finding.outcome) &&
      !hasQuestionRow(finding, new Set(stopping.keys())) &&
      !isListedResidual(summary, finding)
  );

  const row = (finding: Finding): string[] => {
    const question = unsettledQuestion(finding);
    const tag =
      stopping.has(finding.id) ?
        blockingTag(finding)
      : leftStandingTag(finding, ({isAuthored}) => isAuthored !== false);
    const number = stopping.get(finding.id);

    return findingRow(summary, finding, {
      ...(isNumbered && number !== undefined ? {number} : {}),
      ...(question === undefined ? {} : {question: listText(question)}),
      ...(tag === undefined ? {} : {tag}),
    });
  };

  return [
    ...rowSection(
      '### Blocking the merge',
      unfixed.filter(({id}) => stopping.has(id)).flatMap(row)
    ),
    ...rowSection(
      '### Also unfixed',
      unfixed.filter(({id}) => !stopping.has(id)).flatMap(row)
    ),
  ];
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
    findingRow(summary, {
      failureScenario:
        ('failureScenario' in finding ?
          finding.failureScenario
        : finding.failure_scenario) ?? '',
      file: finding.file,
      id: finding.id ?? '',
      ...(finding.line === undefined ? {} : {line: finding.line}),
      severity: finding.severity,
      summary: finding.summary,
    })
  );

  return rowSection('### In the pull request description', rows);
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
export const echoedAcceptSection = (summary: AuditSummary): string[] =>
  rowSection(
    '### Settled by an earlier accept',
    summary.findings.flatMap(({echoedAccept, ...finding}) =>
      echoedAccept === undefined || finding.isSecurity ?
        []
      : findingRow(summary, finding, {
          note: `Accepted as: ${asSentenceEnd(listText(echoedAccept))}`,
        })
    )
  );

/**
 * The refuted findings, and the disputed ones the requirements contradict,
 * each with who or what refuted it and why.
 */
export const refutedSection = (summary: AuditSummary): string[] =>
  rowSection(
    '### Refuted',
    summary.findings
      .filter(
        (finding) =>
          (finding.outcome === 'refuted' || finding.outcome === 'disputed') &&
          !finding.isSecurity
      )
      .flatMap((finding) =>
        findingRow(summary, finding, {
          note: `${finding.refutation?.by ?? (finding.outcome === 'disputed' ? 'Requirements' : 'Challenger')}: ${asSentenceEnd(firstSentence(listText(finding.refutation?.reason ?? '')) || 'no reason recorded')}`,
        })
      )
  );
