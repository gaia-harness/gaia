/** The audit summary's lists of findings a person still needs to read. */
import {rowSeverity} from '../residue/left-row.js';
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import type {Acceptance} from './accept.js';
import {
  acceptNumbers,
  findingRow,
  numberField,
  refutationNote,
  rowSection,
  uncheckedField,
} from './comment-finding-row.js';
import {
  asSentenceEnd,
  capitalized,
  isLeftoverOf,
  isTestRowOf,
  listText,
} from './comment-format.js';
import {publicCarried} from './comment-withheld.js';
import type {AuditSummary} from './comment.js';
import {unsettledQuestion} from './finding-notes.js';
import {SECURITY_TEXT} from './park-comment.js';
import {asPriorFinding} from './parked-minors.js';
import {isTriagedTag, leftStandingTag, REASON_TAGS} from './reason-tags.js';
import {uncheckedPriors} from './record-tier-fields.js';
import type {RecordFinding} from './record.js';
import {isSettledByWordsAlone} from './security-record.js';
import type {Finding} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE, SUITE_SOURCE} from './state.js';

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

/** A row's `note` field: `note`, then the accepted summary a finding settled under other words. */
export const noteWithAccept = (
  note: string | undefined,
  {echoedAccept}: Pick<Finding, 'echoedAccept'>
): {note?: string} => {
  const notes = [
    note,
    echoedAccept === undefined ? undefined : (
      `Accepted as: ${asSentenceEnd(listText(echoedAccept))}`
    ),
  ].filter((each) => each !== undefined);

  return notes.length === 0 ? {} : {note: notes.join(' · ')};
};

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
    .map(asPriorFinding)
    .filter(
      (finding) =>
        !isAcceptedFinding(settlingOf(summary), finding) &&
        !summary.leftovers.some((leftover) => isLeftoverOf(leftover, finding))
    );

// The earlier run's unfixed findings a narrow run carried unchecked and lists
// nowhere else: a run that stops settles them into no residual.
const carriedUnfixed = (summary: AuditSummary): Finding[] =>
  unfixedOf(summary, publicCarried(summary));

/** The earlier run's unfixed findings this run left unchecked, those a security finding keeps out of the summary included. */
export const standingUnfixed = (summary: AuditSummary): Finding[] =>
  unfixedOf(summary, uncheckedPriors(summary));

// A clean run republished as parked has already settled its findings into
// residuals, which the summary lists below.
const isListedResidual = (summary: AuditSummary, finding: Finding): boolean =>
  summary.leftovers.some(
    (leftover) =>
      isTestRowOf(leftover, finding) ||
      (leftover.class === `audit-${finding.outcome}` &&
        isLeftoverOf(leftover, finding))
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
 * A stopped run's unfixed findings: the ones it stopped on, and a failing test
 * suite, under `Blocking the merge`, then the rest and any a narrow run carried
 * under `Also unfixed`, less any already listed as a residual and any with a
 * row under the open requirement questions. An unattended park with several
 * numbers each blocking row but the suite's, since an `audit-accept` line takes
 * the number and none can clear a failing suite. With those lines in this
 * comment (`isWithSteps`), each security finding one names gets a row of its
 * number, severity and any not-double-checked note, never its detail; otherwise
 * the park comment says it.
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

  // The run stops on a failing suite with no finding named, since no person's
  // accept can clear it.
  const isBlockingRow = ({id, source}: Finding): boolean =>
    stopping.has(id) || source === SUITE_SOURCE;

  const row = (finding: Finding): string[] => {
    const question = unsettledQuestion(finding);
    // An edit to the description settles a finding on it, so no reason fits.
    const tag =
      finding.file === PR_BODY_FILE ? undefined
      : isBlockingRow(finding) ? blockingTag(finding)
      : isAcceptedFinding(settlingOf(summary), finding) ? REASON_TAGS.kept
      : leftStandingTag(
          finding,
          (standing) =>
            standing.isAuthored ?? summary.isAuthored?.(standing) ?? true
        );

    // A run can stop on a finding the requirements contradict.
    const note =
      finding.outcome === 'disputed' ? refutationNote(finding)
      : stopping.has(finding.id) ? uncheckedField(finding).note
      : undefined;

    return findingRow(summary, finding, {
      ...numberField(numbers, finding),
      ...noteWithAccept(note, finding),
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
      ...unfixed.filter(isBlockingRow).flatMap(row),
      ...securityRows,
    ]),
    ...rowSection(
      '### Also unfixed',
      [
        ...unfixed.filter((finding) => !isBlockingRow(finding)),
        ...carriedUnfixed(summary),
      ].flatMap(row)
    ),
  ];
};

/**
 * A clean run's findings on the pull request's description, this run's and
 * the ones in `carried`: the findings a narrow run carried from an earlier run
 * that the summary may show (`publicCarried`).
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
 * skips them, but a person still has to read them before merging.
 */
export const descriptionSection = (
  summary: AuditSummary,
  carried: readonly RecordFinding[]
): string[] => {
  const rows = descriptionFindings(summary, carried).flatMap((finding) =>
    findingRow(
      summary,
      {
        failureScenario:
          ('failureScenario' in finding ?
            finding.failureScenario
          : finding.failure_scenario) ?? '',
        file: finding.file,
        id: finding.id ?? '',
        ...(finding.line === undefined ? {} : {line: finding.line}),
        ...(finding.requirement === undefined ?
          {}
        : {requirement: finding.requirement}),
        severity: finding.severity,
        summary: finding.summary,
      },
      noteWithAccept(
        undefined,
        'echoedAccept' in finding ? finding : {echoedAccept: undefined}
      )
    )
  );

  return rowSection('### In the pull request description', rows);
};

const SECURITY_QUESTION_LINE =
  '- A security finding raised a requirement question (recorded locally).';

/**
 * Whether a diverted security finding raised a requirement question. Its
 * details never reach the summary, whatever the verdict.
 */
export const hasSecurityQuestion = (summary: AuditSummary): boolean => {
  const stopping = new Set(summary.stoppingFindings.map(({id}) => id));

  // A carried question stays silent when only the run's security set marks
  // its finding security: it was asked of a finding no one flagged. One a review
  // flags security this run is noted.
  return summary.findings.some(
    (finding) =>
      finding.isSecurity &&
      !isSettledByWordsAlone(finding) &&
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
        ...noteWithAccept(
          notes.length === 0 ? undefined : notes.join(' · '),
          finding
        ),
        question: listText(unsettledQuestion(finding) ?? ''),
      });
    });

  return rowSection('### Open requirement questions', [
    ...rows,
    ...(hasSecurityQuestion(summary) ? [SECURITY_QUESTION_LINE] : []),
  ]);
};

// Whether another list of the summary holds `finding`'s row: the kept rows, the
// description's on a clean run, the unfixed and question rows otherwise.
const isListedElsewhere = (
  summary: AuditSummary,
  finding: Finding
): boolean => {
  const isKept = summary.leftovers.some(
    (leftover) => !isTriagedTag(leftover.tag) && isLeftoverOf(leftover, finding)
  );

  if (isKept) return true;

  const isUnfixed = unfixedOutcomes.has(finding.outcome);

  return summary.verdict === 'clean' ?
      isUnfixed && finding.file === PR_BODY_FILE
    : isUnfixed || summary.stoppingFindings.some(({id}) => id === finding.id);
};

/**
 * The findings with an `echoedAccept` that no other list holds, each beside that
 * accepted summary, so a wrong match is seen. A listed one's row carries it.
 */
export const echoedAcceptSection = (summary: AuditSummary): string[] =>
  rowSection(
    '### Settled by an earlier accept',
    summary.findings.flatMap((finding) =>
      (
        finding.echoedAccept === undefined ||
        finding.isSecurity ||
        isListedElsewhere(summary, finding)
      ) ?
        []
      : findingRow(summary, finding, noteWithAccept(undefined, finding))
    )
  );
