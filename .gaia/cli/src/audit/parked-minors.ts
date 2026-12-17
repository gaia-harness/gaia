/** What a parked run's record left standing at the head an accepted park reruns. */
import path from 'node:path';
import {settlingAccepts} from './accept-settle.js';
import type {RecordedAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {carriedNotes, thisRunNotes} from './finding-notes.js';
import {isFixableMinor, isLoopAuthoredMinor} from './minor-rubric.js';
import {carriedFields, keptQuestion, settleDeferredAgain} from './re-report.js';
import {auditRecordSchema, recordDirectory} from './record.js';
import type {AuditRecord, RecordFinding} from './record.js';
import {LEFT_STANDING} from './review-scope.js';
import type {Finding, FlowContext} from './state.js';
import {
  isAbandonedFixNote,
  isCriticalOrMajor,
  isFixerNote,
  PR_BODY_FILE,
} from './state.js';
import {git, parseJson} from './step-helpers.js';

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

/**
 * Puts the leftovers an earlier run recorded back into `state`, less one this
 * run raised itself: no stage of the rerun reliably raises them again.
 */
export const restoreLeftovers = (
  {leftovers}: Pick<FlowContext['state'], 'leftovers'>,
  recorded: NonNullable<AuditRecord['leftovers']>
): void => {
  leftovers.push(
    ...recorded.filter(
      (entry) =>
        !leftovers.some(
          (own) =>
            own.class === entry.class &&
            own.path === entry.path &&
            own.line === entry.line &&
            own.summary === entry.summary
        )
    )
  );
};

/** The route the parked run at this head took, when its record says. */
export const parkedRoute = (
  context: ParkedContext
): AuditRecord['route'] | undefined => parkedRecord(context)?.route;

/**
 * The parked run's findings on the pull request's description, which
 * `parkedMinors` skips since no fix edits the description, but a person still
 * has to read: a rerun with no stage run keeps them under their recorded
 * outcome, an open one as `recorded`.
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

// Whether a line counted at `since` still counts at `to`: the file is unchanged
// between them.
const isLineKept = (
  context: FlowContext,
  file: string,
  {since, to}: {since: string; to: string}
): boolean =>
  since === to ||
  git(context, 'diff', '--quiet', since, to, '--', `:(literal)${file}`)
    .exitCode === 0;

// Whether a fix already took it and left it: abandoned, declined or disputed by
// its fixer in this run, or past its scope budget in this run or the one it is
// carried from. In an unattended run, also one whose repair needs a protected
// path, which an attended fixer may edit.
const isTriedMinor = (
  {isUnattendedAutonomy}: FlowContext,
  finding: Finding
): boolean =>
  !isCriticalOrMajor(finding) &&
  (finding.outcome === 'scope-exceeded' ||
    (finding.outcome === 'protected' && isUnattendedAutonomy) ||
    thisRunNotes(finding).some(
      (note) => isAbandonedFixNote(note) || isFixerNote(note)
    ));

// Whether a fix round takes `raised` and will not take `prior`. A Critical or
// Major never gives way to the Minor raise. Outside the full loop a deferred one
// stays deferred, and a tried one (`isTriedMinor`) keeps its entry.
const isRaiseTaken = (
  context: FlowContext,
  {prior, raised}: {prior: Finding; raised: Finding}
): boolean => {
  if (isCriticalOrMajor(prior) || !isFixableMinor(context, raised)) {
    return false;
  }

  if (context.loop !== undefined) return !isFixableMinor(context, prior);

  return (
    prior.outcome !== 'deferred' &&
    !isTriedMinor(context, prior) &&
    (prior.outcome !== 'open' || !isFixableMinor(context, prior))
  );
};

// Settles one raise of `prior` and returns the finding the caller drops. When
// `isRaiseTaken`, `prior` gives way to the raise, so the defect is fixed in this
// run; a deferred one the full loop takes is settled again with the raise; any
// other absorbs the raise and stays the one entry tracking the defect.
const foldOne = (
  context: FlowContext,
  {prior, raised}: {prior: Finding; raised: Finding}
): Finding => {
  const isDeferred = prior.outcome === 'deferred';

  if (isRaiseTaken(context, {prior, raised})) {
    const fixerNotes = prior.notes.filter(isFixerNote);

    if (context.loop === undefined && fixerNotes.length > 0) {
      raised.notes.unshift(...carriedNotes({notes: fixerNotes}, prior.id));
    }

    raised.notes.push(
      `raises again ${prior.id}, ${isDeferred ? 'deferred' : 'left standing'} in an earlier run`
    );

    return prior;
  }

  if (isDeferred && isLoopAuthoredMinor(context, prior)) {
    settleDeferredAgain(prior);
  }

  prior.notes.push(`raised again as ${raised.id}`);

  if (prior.failureScenario === '') {
    prior.failureScenario = raised.failureScenario;
  }

  // A record that kept no category leaves the carried one the default.
  if (prior.category === 'defect' && raised.category !== '') {
    prior.category = raised.category;
  }

  return raised;
};

// The full loop holds no carried finding that stays left standing as recorded:
// it retries or defers each.
const isFoldable = (
  {loop}: Pick<FlowContext, 'loop'>,
  {outcome}: Finding
): boolean =>
  outcome === 'open' ||
  outcome === 'deferred' ||
  (loop === undefined && LEFT_STANDING.includes(outcome));

/**
 * The findings the caller drops so a defect raised again keeps one entry:
 * each Minor in `found` that raises a `carried` one again (`isFoldable`),
 * folded into it, or a carried one the raise replaces. A raise is the same
 * file, line and summary, the line counted in text unchanged between the two
 * raises, and never a security one: the carried finding is not security. Any
 * other stays its own entry, the safe side: a second fix entry, never a lost
 * finding.
 */
const foldReRaised = (
  context: FlowContext,
  found: readonly Finding[],
  carried: readonly Finding[]
): Set<Finding> => {
  const folded = new Set<Finding>();
  const minors = found.filter(
    (raised) =>
      !isCriticalOrMajor(raised) &&
      !raised.isSecurity &&
      raised.isFlaggedSecurity !== true &&
      raised.line !== undefined &&
      raised.raisedAt !== undefined &&
      !carried.includes(raised)
  );

  for (const raised of minors) {
    const prior = carried.find(
      (entry) =>
        isFoldable(context, entry) &&
        entry.file === raised.file &&
        entry.line === raised.line &&
        entry.summary === raised.summary &&
        entry.raisedAt !== undefined &&
        isLineKept(context, entry.file, {
          since: entry.raisedAt,
          to: raised.raisedAt ?? '',
        })
    );

    if (prior !== undefined) folded.add(foldOne(context, {prior, raised}));
  }

  return folded;
};

/**
 * Drops from the run each finding `foldReRaised` gives. Returns whether a
 * finding is still held, for the caller's own lists.
 */
export const dropReRaised = (
  context: FlowContext,
  found: readonly Finding[],
  carried: readonly Finding[]
): ((finding: Finding) => boolean) => {
  const folded = foldReRaised(context, found, carried);
  const isKept = (finding: Finding): boolean => !folded.has(finding);

  context.state.findings = context.state.findings.filter(isKept);

  return isKept;
};

/**
 * A review's `found` outside the full loop, less each Minor that raises again
 * one already tried (`isTriedMinor`), which is dropped from the run too: the
 * earlier entry keeps tracking it, and `authoredOpenMinors` says whether a fix
 * takes that one again.
 */
export const foldTriedMinors = (
  context: FlowContext,
  found: Finding[]
): Finding[] => {
  if (context.loop !== undefined) return found;

  const {state} = context;
  const tried = state.findings.filter(
    (finding) => !found.includes(finding) && isTriedMinor(context, finding)
  );

  return found.filter(dropReRaised(context, found, tried));
};
