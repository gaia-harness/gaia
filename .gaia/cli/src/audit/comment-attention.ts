/**
 * The audit comment's lists of findings that still need a person: a stopped
 * run's blocking requirement questions and unfixed findings, and the refuted
 * and disputed findings, with who or what refuted each and why.
 */
import {leftRowLines, rowSeverity} from '../residue/left-row.js';
import type {LeftRow} from '../residue/left-row.js';
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding, numberStopping} from './accept.js';
import type {Acceptance} from './accept.js';
import {
  asSentenceEnd,
  capitalized,
  firstSentence,
  listText,
  rowLocation,
} from './comment-format.js';
import {findingLabel} from './comment-labels.js';
import type {AuditSummary} from './comment.js';
import {unsettledQuestion} from './finding-notes.js';
import {NOT_DOUBLE_CHECKED, SECURITY_TEXT} from './park-comment.js';
import {asFinding} from './parked-minors.js';
import {leftStandingTag, REASON_TAGS} from './reason-tags.js';
import {carriedFindings, uncheckedPriors} from './record-tier-fields.js';
import type {RecordFinding} from './record.js';
import type {Finding} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE} from './state.js';

/** One finding's row in the comment's lists, with its link and its label on a rerun. */
const findingRow = (
  summary: AuditSummary,
  finding: Pick<
    Finding,
    | 'failureScenario'
    | 'file'
    | 'id'
    | 'line'
    | 'raisedAt'
    | 'severity'
    | 'summary'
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
      ...(finding.raisedAt === undefined ? {} : {raisedAt: finding.raisedAt}),
      severity: finding.severity,
      summary: finding.summary,
      ...extra,
    },
    summary.links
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

/** Every head's accepts that settle here; only this head's `accepted` when the summary carries neither set. */
export const settlingOf = (summary: AuditSummary): readonly Acceptance[] =>
  summary.everyAccept === undefined && summary.headAccepts === undefined ?
    summary.accepted
  : settlingAccepts(summary);

// The findings in `priors` still unfixed and listed nowhere else. One a person
// accepted has its kept row, and the residuals list shows a deferred one.
const unfixedOf = (
  summary: AuditSummary,
  priors: readonly RecordFinding[]
): Finding[] =>
  priors
    .filter(
      ({outcome}) => outcome !== undefined && unfixedOutcomes.has(outcome)
    )
    .map((prior) =>
      asFinding({...prior, id: prior.id ?? ''}, true, 'the earlier run')
    )
    .filter(
      (finding) =>
        !isAcceptedFinding(settlingOf(summary), finding) &&
        !summary.leftovers.some(
          (leftover) =>
            `${leftover.path}:${leftover.line}` === rowLocation(finding) &&
            leftover.summary === finding.summary
        )
    );

// The earlier run's unfixed findings a narrow run carried unchecked and lists
// nowhere else: a run that stops settles them into no residual.
const carriedUnfixed = (summary: AuditSummary): Finding[] =>
  unfixedOf(summary, carriedFindings(summary));

/** The earlier run's unfixed findings this run left unchecked, those a security finding keeps out of the comment included. */
export const standingUnfixed = (summary: AuditSummary): Finding[] =>
  unfixedOf(summary, uncheckedPriors(summary));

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

// The number each finding's `audit-accept` line takes, the stopping file's,
// security findings included. Shown only when a person reads the lines in a
// comment and there are several; a moved head lists none to accept.
const acceptNumbers = (summary: AuditSummary): ReadonlyMap<string, number> =>
  (
    summary.isUnattended &&
    summary.isHeadMoved !== true &&
    summary.stoppingFindings.length > 1
  ) ?
    new Map(
      numberStopping(summary.stoppingFindings).map(({id, number}) => [
        id,
        number,
      ])
    )
  : new Map();

// The row's `number` field, absent when the finding shows none.
const numberField = (
  numbers: ReadonlyMap<string, number>,
  {id}: Finding
): Pick<LeftRow, 'number'> => {
  const number = numbers.get(id);

  return number === undefined ? {} : {number};
};

// The row's `note` field on a blocking finding whose challenger call failed
// twice.
const uncheckedField = ({challenger}: Finding): Pick<LeftRow, 'note'> =>
  challenger === 'not-challenged' ? {note: NOT_DOUBLE_CHECKED} : {};

// Who or what refuted a finding, and why.
const refutationNote = ({outcome, refutation}: Finding): string =>
  `${refutation?.by ?? (outcome === 'disputed' ? 'Requirements' : 'Challenger')}: ${asSentenceEnd(firstSentence(listText(refutation?.reason ?? '')) || 'no reason recorded')}`;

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
 * merge`, then the rest and any a narrow run carried under `Also unfixed`, less any already listed as a
 * residual and any with a row under the open requirement questions. An
 * unattended park with several numbers each blocking row, since an
 * `audit-accept` line takes the number. With those lines in this comment
 * (`isWithSteps`), each security finding one names gets a row of its number,
 * severity and any not-double-checked note, never its detail; otherwise the
 * park comment says it.
 */
export const unfixedSections = (
  summary: AuditSummary,
  {isWithSteps}: {isWithSteps: boolean}
): string[] => {
  const stopping = new Set(summary.stoppingFindings.map(({id}) => id));
  const numbers = acceptNumbers(summary);
  const unfixed = summary.findings.filter(
    (finding) =>
      !finding.isSecurity &&
      (unfixedOutcomes.has(finding.outcome) || stopping.has(finding.id)) &&
      !hasQuestionRow(finding, stopping) &&
      !isListedResidual(summary, finding)
  );

  const row = (finding: Finding): string[] => {
    const question = unsettledQuestion(finding);
    // An edit to the description settles a finding on it, so no reason fits.
    const tag =
      finding.file === PR_BODY_FILE ? undefined
      : stopping.has(finding.id) ? blockingTag(finding)
      : isAcceptedFinding(settlingOf(summary), finding) ? REASON_TAGS.kept
      : leftStandingTag(
          finding,
          (standing) =>
            standing.isAuthored ?? summary.isAuthored?.(standing) ?? true
        );

    return findingRow(summary, finding, {
      ...numberField(numbers, finding),
      ...(stopping.has(finding.id) ? uncheckedField(finding) : {}),
      // A run can stop on a finding the requirements contradict.
      ...(finding.outcome === 'disputed' ?
        {note: refutationNote(finding)}
      : {}),
      ...(question === undefined ? {} : {question: listText(question)}),
      ...(tag === undefined ? {} : {tag}),
    });
  };

  const securityRows = summary.stoppingFindings
    .filter(({id, isSecurity}) => isWithSteps && isSecurity && numbers.has(id))
    .map((finding) => {
      const {note} = uncheckedField(finding);
      const suffix = note === undefined ? '' : ` · ${note}`;

      return `- ${rowSeverity(finding.severity)} · ${capitalized(SECURITY_TEXT)}<br>Finding ${numbers.get(finding.id) ?? ''}${suffix}`;
    });

  return [
    ...rowSection('### Blocking the merge', [
      ...unfixed.filter(({id}) => stopping.has(id)).flatMap(row),
      ...securityRows,
    ]),
    ...rowSection(
      '### Also unfixed',
      [
        ...unfixed.filter(({id}) => !stopping.has(id)),
        ...carriedUnfixed(summary),
      ].flatMap(row)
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
 * description and the merge leaves them in no code, so the residuals list
 * skips them, but a person still has to read them before the description becomes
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

/** The findings a park stopped on over a requirement question, each with its question. */
export const blockingQuestionsSection = (summary: AuditSummary): string[] => {
  const stopping = new Set(summary.stoppingFindings.map(({id}) => id));
  const numbers = acceptNumbers(summary);
  const rows = summary.findings
    .filter((finding) => hasQuestionRow(finding, stopping))
    .flatMap((finding) => {
      const notes = [
        uncheckedField(finding).note,
        finding.outcome === 'disputed' ? refutationNote(finding) : undefined,
      ].filter((note) => note !== undefined);

      return findingRow(summary, finding, {
        ...numberField(numbers, finding),
        ...(notes.length === 0 ? {} : {note: notes.join(' · ')}),
        question: listText(unsettledQuestion(finding) ?? ''),
      });
    });

  return rowSection('### Open requirement questions', [
    ...rows,
    ...(hasSecurityQuestion(summary) ? [SECURITY_QUESTION_LINE] : []),
  ]);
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
 * The findings closed as not a defect, with who or what refuted each and why,
 * less any the run stopped on, which `unfixedSections` lists.
 */
export const refutedSection = (summary: AuditSummary): string[] => {
  const stopping = new Set(summary.stoppingFindings.map(({id}) => id));

  return rowSection(
    '### Refuted',
    summary.findings
      .filter(
        (finding) =>
          (finding.outcome === 'refuted' || finding.outcome === 'disputed') &&
          !stopping.has(finding.id) &&
          !finding.isSecurity
      )
      .flatMap((finding) =>
        findingRow(summary, finding, {
          note: refutationNote(finding),
        })
      )
  );
};
