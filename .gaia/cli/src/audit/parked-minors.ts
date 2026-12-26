/** What a parked run's record left standing at the head an accepted park reruns. */
import path from 'node:path';
import {isSameContent} from './accept-defects.js';
import {settlingAccepts} from './accept-settle.js';
import type {RecordedAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {carriedNotes} from './finding-notes.js';
import {originIdOf} from './fix-siblings.js';
import {isFixableMinor} from './minor-rubric.js';
import {isProseSummary} from './prose-summary.js';
import {carriedFields, keptQuestion} from './re-report.js';
import {
  auditRecordSchema,
  isCodeReviewed,
  isLeftUnknown,
  isUnreadableRecordOf,
  isUntiered,
  isWholeWordingRecord,
  recordDirectory,
} from './record.js';
import type {AuditRecord, RecordFinding, ReplacedFields} from './record.js';
import {LEFT_STANDING} from './review-scope.js';
import {comparableFile, statedProblem} from './run-security.js';
import {readStandingSecurity} from './security-record.js';
import type {AuditState, Finding, FlowContext, Leftover} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE} from './state.js';
import {parseJson} from './step-helpers.js';

// A finding the record holds on the code, never a PR-body one.
const isOnCode = (
  finding: RecordFinding
): finding is RecordFinding & {id: string} =>
  finding.id !== undefined && finding.file !== PR_BODY_FILE;

// A Minor the parked run's record left standing or deferred.
const isCarriedMinor = (
  finding: RecordFinding
): finding is RecordFinding & {id: string} =>
  isOnCode(finding) &&
  !isCriticalOrMajor(finding) &&
  (finding.outcome === 'open' ||
    finding.outcome === 'deferred' ||
    (finding.outcome !== undefined && LEFT_STANDING.includes(finding.outcome)));

// A Minor the fixer left or disputed takes the rerun's fix round again; one
// past its scope budget or on a protected path (`scope-exceeded`,
// `protected`), or deferred, keeps its outcome.
// subset of .gaia/cli/src/audit/state.ts#findingOutcomes
const REFIXED: readonly Finding['outcome'][] = ['open', 'polish', 'recorded'];

type ParkedContext = Pick<
  FlowContext,
  'effects' | 'mainRoot' | 'pr' | 'preAuditHead'
>;

const textAtHead = (context: ParkedContext): string | undefined =>
  context.effects.readFile(
    path.join(
      recordDirectory(context.mainRoot),
      `record-${context.preAuditHead}.json`
    )
  );

// The record at this head, when it is this pull request's.
const recordAtHead = (context: ParkedContext): AuditRecord | undefined => {
  const parsed = auditRecordSchema.safeParse(
    parseJson(textAtHead(context) ?? '')
  );

  return (
      parsed.success &&
        parsed.data.pr === context.pr &&
        parsed.data.head === context.preAuditHead
    ) ?
      parsed.data
    : undefined;
};

// What the park at this head left standing, from its own record or from that
// of an interrupted run that replaced it.
const parkedRecord = (
  context: ParkedContext
): AuditRecord['park'] | undefined => {
  const record = recordAtHead(context);

  return record?.park ?? record;
};

const isWordingUnread = (record: AuditRecord): boolean =>
  isWholeWordingRecord(record) && record.reviewed !== true;

/** Whether the park at this head came before its wording check of the whole branch had run. */
export const isParkWordingUnread = (context: ParkedContext): boolean => {
  const record = recordAtHead(context);

  if (record === undefined) return false;

  return record.park === undefined ?
      isWordingUnread(record)
    : record.park.is_wording_unread === true;
};

// A file at this head that does not parse and could be this pull request's.
const isUnreadableAtHead = (context: ParkedContext): boolean => {
  const text = textAtHead(context);

  return (
    text !== undefined && isUnreadableRecordOf(parseJson(text), context.pr)
  );
};

/** What a record keeps of the one it replaces: `replaced_untiered` for every narrow plan, the rest for the wiki wording route. */
export const replacedFindings = (context: ParkedContext): ReplacedFields => {
  const record = recordAtHead(context);

  if (record === undefined) {
    return isUnreadableAtHead(context) ? {replaced_unreadable: true} : {};
  }

  const {
    findings = [],
    park,
    replaced_findings: replaced,
    replaced_review_at: replacedReviewAt,
    verdict,
    written_at: writtenAt,
  } = record;
  const isCleanReview = verdict === 'clean' && isCodeReviewed(record);
  // A clean code review settles its own fixes and all it replaced, but not
  // what it left standing.
  const unsettled =
    isCleanReview ?
      findings.filter(({outcome}) => outcome !== 'fixed')
      // `park` holds what the interrupted run itself replaced, so a record
      // that names that already is not read twice.
    : [...findings, ...(replaced ?? park?.findings ?? [])];
  const kept = unsettled.filter(({summary}) => !isProseSummary(summary));
  const reviewedAt = isCleanReview ? writtenAt : replacedReviewAt;

  return {
    ...(kept.length === 0 ? {} : {replaced_findings: kept}),
    ...(reviewedAt === undefined ? {} : {replaced_review_at: reviewedAt}),
    ...(!isCleanReview && isLeftUnknown(record) ?
      {replaced_unreadable: true}
    : {}),
    // A clean code review does not clear this one: it says nothing of what
    // that older run raised and fixed.
    ...(isUntiered(record) ? {replaced_untiered: true} : {}),
  };
};

/** The `park` field of an interrupted run's record, from the record it replaces. */
export const replacedPark = (
  context: ParkedContext
): Pick<AuditRecord, 'park'> => {
  const record = recordAtHead(context);

  if (record?.verdict !== 'parked') {
    return record?.park === undefined ? {} : {park: record.park};
  }

  const {
    findings,
    leftovers,
    route,
    withheld_deferred: withheldDeferred,
  } = record;

  return {
    park: {
      findings,
      ...(isWordingUnread(record) ? {is_wording_unread: true} : {}),
      leftovers,
      route,
      withheld_deferred: withheldDeferred,
    },
  };
};

// A record finding as this run's, carried from `from`; `parkedMinors` says
// which outcome it takes.
const asFinding = (
  prior: RecordFinding & {id: string},
  isOutcomeKept: boolean,
  from = 'the parked run at this head'
): Finding => {
  const outcome =
    (
      prior.outcome === undefined ||
      (!isOutcomeKept && REFIXED.includes(prior.outcome))
    ) ?
      'open'
    : prior.outcome;

  return {
    ...carriedFields(prior),
    category: prior.category ?? 'defect',
    failureScenario: prior.failure_scenario ?? '',
    notes: carriedNotes(prior, from),
    outcome,
    ...keptQuestion(prior, {outcome}),
  };
};

/** An earlier run's recorded finding as this run's, under its recorded outcome. */
export const asPriorFinding = (prior: RecordFinding): Finding =>
  asFinding({...prior, id: prior.id ?? ''}, true, 'the earlier run');

/**
 * Every finding id the parked run at this head recorded, a fixed finding's
 * included, and each id a sibling's or stale reference's summary in its
 * record names: an earlier head may have fixed that finding, so the record
 * need not hold it.
 */
export const parkedIds = (context: ParkedContext): string[] =>
  (parkedRecord(context)?.findings ?? []).flatMap(({id, summary}) =>
    [id, originIdOf(summary)].filter((named) => named !== undefined)
  );

/** The leftovers no finding raised that the parked run at this head recorded. */
export const parkedLeftovers = (
  context: ParkedContext
): NonNullable<AuditRecord['leftovers']> =>
  parkedRecord(context)?.leftovers ?? [];

/** How many unaccepted findings the parked run at this head withheld as security. */
export const parkedWithheldDeferred = (context: ParkedContext): number =>
  parkedRecord(context)?.withheld_deferred ?? 0;

const problemKey = ({file, summary}: {file: string; summary: string}): string =>
  JSON.stringify([comparableFile(file), statedProblem(summary)]);

// How many problems the security record's unaccepted findings state are among
// `raised`, by file and stated problem. One worded another way matches none and
// stays counted. Each counts once: the record can hold one finding twice, a
// review can raise one twice, and a public count too high beats one too low.
const countRaisedAgain = (
  context: FlowContext,
  raised: readonly Finding[]
): number => {
  const accepts = settlingAccepts(context.state);
  const withheld = readStandingSecurity(context).filter(
    (entry) =>
      entry.summary !== '' &&
      !accepts.some(({finding}) => isSameContent(finding, entry))
  );
  const raisedKeys = new Set(
    raised
      .filter((finding) => finding.isSecurity && finding.outcome !== 'refuted')
      .map((finding) => problemKey(finding))
  );

  return [...new Set(withheld.map((entry) => problemKey(entry)))].filter(
    (key) => raisedKeys.has(key)
  ).length;
};

/**
 * Runs the stages a cut-short park owes with the park's count of withheld
 * security findings in the state, then takes off one for each file and stated
 * problem those stages raised again, which this run counts as its own.
 */
export const carryWithheldDeferred = async (
  context: FlowContext,
  runStages: () => Promise<void>
): Promise<void> => {
  const {state} = context;
  const carried = new Set(state.findings);

  state.withheldDeferred = parkedWithheldDeferred(context);

  try {
    await runStages();
  } finally {
    const remaining =
      state.withheldDeferred -
      countRaisedAgain(
        context,
        state.findings.filter((finding) => !carried.has(finding))
      );

    if (remaining > 0) {
      state.withheldDeferred = remaining;
    } else {
      delete state.withheldDeferred;
    }
  }
};

/** The leftovers a run publishes: its own, then the earlier run's it did not raise itself. */
export const reportedLeftovers = ({
  earlierLeftovers = [],
  leftovers,
}: Pick<AuditState, 'earlierLeftovers' | 'leftovers'>): Leftover[] => [
  ...leftovers,
  ...earlierLeftovers.filter(
    (entry) =>
      !leftovers.some(
        (own) =>
          own.class === entry.class &&
          own.path === entry.path &&
          own.line === entry.line &&
          own.summary === entry.summary
      )
  ),
];

/** The route the parked run at this head took, when its record says. */
export const parkedRoute = (
  context: ParkedContext
): AuditRecord['route'] | undefined => parkedRecord(context)?.route;

/**
 * The parked run's findings on the pull request's description, which
 * `parkedMinors` skips since no fix edits the description, but a person still
 * has to read: the rerun after an accepted park, outside the full loop's stages,
 * keeps them under their recorded outcome, an open one as `recorded`, until its
 * PR review has read the description again.
 */
export const parkedDescriptionFindings = (context: ParkedContext): Finding[] =>
  (parkedRecord(context)?.findings ?? [])
    .filter(
      (prior): prior is RecordFinding & {id: string} =>
        prior.id !== undefined && prior.file === PR_BODY_FILE
    )
    .map((prior) => {
      const finding = asFinding(prior, true);

      return finding.outcome === 'open' ?
          {...finding, outcome: 'recorded'}
        : finding;
    });

/**
 * The Minors the parked run left at this head, from its record, as this run's:
 * the rerun starts at the PR review, so nothing else raises them again. In the
 * full loop one a fix round takes again reads as open; every other rerun
 * passes `isOutcomeKept` and keeps the outcome the record gave.
 */
export const parkedMinors = (
  context: ParkedContext,
  {isOutcomeKept = false}: {isOutcomeKept?: boolean} = {}
): Finding[] =>
  (parkedRecord(context)?.findings ?? [])
    .filter(isCarriedMinor)
    .map((prior) => asFinding(prior, isOutcomeKept));

/**
 * The Critical and Major findings the parked run recorded or called polish,
 * such as a sibling in a file the pull request did not change. Its park offered
 * none for accept, so one no accept settles is carried under its recorded
 * outcome.
 */
export const parkedRecordedMajors = (
  context: ParkedContext,
  accepts: RecordedAccepts
): Finding[] => {
  const settling = settlingAccepts(accepts);

  return (parkedRecord(context)?.findings ?? [])
    .filter(isOnCode)
    .filter(
      (prior) =>
        isCriticalOrMajor(prior) &&
        (prior.outcome === 'recorded' || prior.outcome === 'polish')
    )
    .map((prior) => asFinding(prior, true))
    .filter((finding) => !isAcceptedFinding(settling, finding));
};

/**
 * The earlier run's code findings a prose-tier run carries unchecked and still
 * left in the code, under their recorded outcome, less one this run already
 * holds. Its deferred and description findings stay carried: the
 * comment lists those from the record.
 */
export const standingPriorFindings = (
  priors: readonly RecordFinding[],
  held: readonly Finding[]
): Finding[] =>
  priors
    .filter(isOnCode)
    .filter(
      (prior) =>
        prior.outcome !== undefined &&
        LEFT_STANDING.includes(prior.outcome) &&
        !held.some(({id}) => id === prior.id)
    )
    .map((prior) => asFinding(prior, true, 'the earlier run'));

/** A carried deferred finding: tracked work any rerun keeps, unless a person's accept settles it (`settlingAccepts`). */
export const isKeptDeferred = (
  accepts: RecordedAccepts
): ((finding: Finding) => boolean) => {
  const settling = settlingAccepts(accepts);

  return (finding) =>
    finding.outcome === 'deferred' && !isAcceptedFinding(settling, finding);
};

/**
 * What a cut-short park left standing, for the specialist rerun that a person's
 * accepts start: held in its state from the start, so its comment lists each
 * and a second park's record keeps it. Only an authored Minor the park left
 * open, which no fix settled, stays open for the rerun's fix.
 */
export const parkedStanding = (context: FlowContext): Finding[] => {
  const isKept = isKeptDeferred(context.state);

  return [
    ...parkedMinors(context, {isOutcomeKept: true})
      .filter((finding) => finding.outcome !== 'deferred' || isKept(finding))
      .map((finding): Finding =>
        finding.outcome === 'open' && !isFixableMinor(context, finding) ?
          {...finding, outcome: 'recorded'}
        : finding
      ),
    ...parkedRecordedMajors(context, context.state),
  ];
};
