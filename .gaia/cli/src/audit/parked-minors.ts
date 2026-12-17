/** What a parked run's record left standing at the head an accepted park reruns. */
import path from 'node:path';
import {settlingAccepts} from './accept-settle.js';
import type {RecordedAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {carriedNotes} from './finding-notes.js';
import {isFixableMinor} from './minor-rubric.js';
import {carriedFields, keptQuestion} from './re-report.js';
import {auditRecordSchema, recordDirectory} from './record.js';
import type {AuditRecord, RecordFinding} from './record.js';
import {LEFT_STANDING} from './review-scope.js';
import type {Finding, FlowContext, Leftover} from './state.js';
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

// The parked run's record at this head, when it is this pull request's.
const parkedRecord = (context: ParkedContext): AuditRecord | undefined => {
  const parsed = auditRecordSchema.safeParse(
    parseJson(
      context.effects.readFile(
        path.join(
          recordDirectory(context.mainRoot),
          `record-${context.preAuditHead}.json`
        )
      ) ?? ''
    )
  );

  return (
      parsed.success &&
        parsed.data.pr === context.pr &&
        parsed.data.head === context.preAuditHead
    ) ?
      parsed.data
    : undefined;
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

/** The leftovers no finding raised that the parked run at this head recorded. */
export const parkedLeftovers = (
  context: ParkedContext
): NonNullable<AuditRecord['leftovers']> =>
  parkedRecord(context)?.leftovers ?? [];

const isSameLeftover =
  (entry: Leftover) =>
  (other: Leftover): boolean =>
    other.class === entry.class &&
    other.path === entry.path &&
    other.line === entry.line &&
    other.summary === entry.summary;

/**
 * Runs `stages` with the leftovers an earlier run recorded held in `state`, less
 * one this run raises itself. They are held from the start because an interrupt
 * does not cancel the flow: the record it publishes, which feeds the next run,
 * can be written before any `finally` here runs.
 */
export const withRestoredLeftovers = async (
  state: Pick<FlowContext['state'], 'leftovers'>,
  recorded: NonNullable<AuditRecord['leftovers']>,
  stages: () => Promise<void>
): Promise<void> => {
  const restored = new Set<Leftover>();

  for (const entry of recorded) {
    if (!state.leftovers.some(isSameLeftover(entry))) {
      restored.add(entry);
      state.leftovers.push(entry);
    }
  }

  try {
    await stages();
  } finally {
    const own = state.leftovers.filter((entry) => !restored.has(entry));

    state.leftovers = state.leftovers.filter(
      (entry) => !restored.has(entry) || !own.some(isSameLeftover(entry))
    );
  }
};

/** The route the parked run at this head took, when its record says. */
export const parkedRoute = (
  context: ParkedContext
): AuditRecord['route'] | undefined => parkedRecord(context)?.route;

/**
 * The parked run's findings on the pull request's description, which
 * `parkedMinors` skips since no fix edits the description, but a person still
 * has to read: the rerun after an accepted park, outside the full loop's stages,
 * keeps them under their recorded outcome, an open one as `recorded`.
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
