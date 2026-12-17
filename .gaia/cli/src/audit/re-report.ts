/**
 * What a review's re-report, under the id a scoped review echoes, does to the
 * finding this run already holds.
 */
import {settlingAccepts} from './accept-settle.js';
import {matchingAccept} from './accept.js';
import {
  deferralCriterionText,
  isFixableMinor,
  readsEarlierNotes,
} from './minor-rubric.js';
import type {RecordFinding} from './record.js';
import {repoRelative, trackedPath} from './repo-relative.js';
import type {TrackedIndex} from './repo-relative.js';
import {
  comparableFile,
  findingFile,
  isFlagged,
  reopenDeferredSecurity,
} from './run-security.js';
import type {Finding, FlowContext, Severity} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE, severities} from './state.js';
import {stringOrEmpty} from './step-helpers.js';

/** The severity `value` names, in any case; undefined when it names none. */
export const namedSeverity = (value: unknown): Severity | undefined =>
  severities.find(
    (tier) =>
      typeof value === 'string' && tier.toLowerCase() === value.toLowerCase()
  );

// The finding names the file a re-report cited, and the tracked file it matched.
const takeFile = (
  finding: Finding,
  file: string,
  trackedFile: string | undefined
): void => {
  finding.file = file;

  if (trackedFile !== undefined) finding.trackedFile = trackedFile;
};

// A re-report's marks carry over, and neither is ever taken back.
const takeFlags = (
  finding: Finding,
  {security, sibling}: Record<string, unknown>
): void => {
  if (security === true) {
    finding.isFlaggedSecurity = true;
    reopenDeferredSecurity(finding);
  }

  if (sibling === true) finding.isSibling = true;
};

// A repeated note tells the judge nothing new.
const noteOnce = ({notes}: Finding, text: string): void => {
  if (!notes.includes(text)) notes.push(text);
};

// Whether a raised severity puts a settled finding back to work. A protected
// one already parks at Critical or Major, a PR body finding is only recorded,
// and a ruling by the requirements or the judge takes more than a new severity
// to overturn.
const REOPENABLE_OUTCOMES = new Set<Finding['outcome']>([
  'deferred',
  'polish',
  'recorded',
  'refuted',
]);

const isReopenable = ({file, outcome, refutation}: Finding): boolean =>
  REOPENABLE_OUTCOMES.has(outcome) &&
  file !== PR_BODY_FILE &&
  refutation?.by !== 'Judge' &&
  refutation?.by !== 'Requirements';

// A carried finding joins this run's only now that its re-report is accepted.
const addOnce = ({state}: FlowContext, finding: Finding): void => {
  if (!state.findings.includes(finding)) state.findings.push(finding);
};

// The findings the narrow plan carries from the earlier run.
const carriedFindings = ({state: {tier: plan}}: Pick<FlowContext, 'state'>) =>
  plan === undefined || plan.tier === 'full' ? [] : plan.priorFindings;

/** Whether an earlier run carried a finding under `id`, so it is not new. */
export const isCarried = (
  context: Pick<FlowContext, 'state'>,
  {id}: Finding
): boolean => carriedFindings(context).some((prior) => prior.id === id);

/**
 * Whether an earlier run deferred the carried finding under `id`: only the full
 * loop defers, and only a Minor on the pull request's own lines.
 */
export const isCarriedDeferred = (
  context: Pick<FlowContext, 'state'>,
  {id}: Finding
): boolean =>
  carriedFindings(context).some(
    (prior) => prior.id === id && prior.outcome === 'deferred'
  );

/**
 * Whether a carried finding was a Critical or Major that run had challenged and
 * sent to a fix, so its re-report is not challenged a second time.
 */
export const isCarriedJudged = (context: FlowContext, {id}: Finding): boolean =>
  carriedFindings(context).some(
    (prior) =>
      prior.id === id &&
      prior.challenged === true &&
      (prior.outcome === 'fixed' || prior.outcome === 'scope-exceeded') &&
      isCriticalOrMajor(prior)
  );

/** The deferral a carried deferred finding's record kept; an older record keeps none. */
export const carriedDeferral = ({
  deferral,
  outcome,
}: RecordFinding): Pick<Finding, 'deferral'> =>
  deferral === undefined || outcome !== 'deferred' ?
    {}
  : {
      deferral: {
        ...deferral,
        reason: deferralCriterionText[deferral.criterion],
      },
    };

const CARRIED_NOTE = 'carried from ';

/** A carried finding's notes: the fixer notes its record kept, then where it was carried from, which closes them off from this run's. */
export const carriedNotes = (
  prior: Pick<RecordFinding, 'notes'>,
  from: string
): string[] => [...(prior.notes ?? []), `${CARRIED_NOTE}${from}`];

/** What a carried finding keeps of its record's scenario and fixer notes. */
const keptForFix = (
  context: FlowContext,
  finding: Finding,
  prior: Pick<RecordFinding, 'failure_scenario' | 'notes'>
): Pick<RecordFinding, 'failure_scenario' | 'notes'> =>
  readsEarlierNotes(context, finding) ? prior : {};

/** The driver's line for a dispute in `notes` the requirements were silent on; undefined with none. */
export const unrecordedQuestion = (
  notes: readonly string[]
): string | undefined =>
  (
    notes.some(
      (note) =>
        note.startsWith('dispute:') && note.includes('; brief: BRIEF-SILENT')
    )
  ) ?
    'the fixer disputed it and no requirement question was recorded'
  : undefined;

/**
 * The question a carried finding keeps: one reopened for another fix is settled
 * afresh, so only one that keeps its outcome keeps it. A `recorded` one whose
 * record holds none keeps the driver's line for its dispute instead; an open
 * Critical or Major never does, since a question lists it under the open
 * requirement questions.
 */
export const keptQuestion = (
  {notes = [], outcome, question}: RecordFinding,
  finding: Pick<Finding, 'outcome'>
): Pick<Finding, 'question'> => {
  if (finding.outcome !== outcome) return {};

  const kept =
    question ??
    (outcome === 'recorded' ? unrecordedQuestion(notes) : undefined);

  return kept === undefined ? {} : {question: kept};
};

/** What every flow that carries a record's finding into this run keeps of it. */
export const carriedFields = (
  prior: RecordFinding & {id: string}
): Omit<Finding, 'category' | 'failureScenario' | 'notes' | 'outcome'> => ({
  ...carriedDeferral(prior),
  file: prior.file,
  id: prior.id,
  ...(prior.challenged === true ? {isCarriedChallenged: true} : {}),
  // A record holds no security finding, so a mark this run's set adds is never
  // the finding's own flag.
  isFlaggedSecurity: false,
  isSecurity: false,
  ...(prior.sibling === true ? {isSibling: true} : {}),
  ...(prior.line === undefined ? {} : {line: prior.line}),
  // Every flow reads authorship at settleLeftovers, and the recorded line
  // only names the right text at the head that raised it.
  ...(prior.raised_at === undefined ? {} : {raisedAt: prior.raised_at}),
  severity: prior.severity,
  source: prior.id.slice(0, prior.id.lastIndexOf('#')),
  summary: prior.summary,
});

/** The notes this run added to a finding, after any it carried from an earlier run. */
export const thisRunNotes = ({notes}: Finding): string[] =>
  notes.slice(notes.findLastIndex((note) => note.startsWith(CARRIED_NOTE)) + 1);

/** Reopens a carried deferred finding in the full loop, to be settled again in this run. */
export const settleDeferredAgain = (finding: Finding): void => {
  finding.outcome = 'open';
  delete finding.deferral;
  finding.notes.push('deferred in an earlier run: settled again');
};

// Outside the full loop a prose-check one stays recorded, since no scope budget
// bounds its fix.
const isRetriedMinor = (context: FlowContext, finding: Finding): boolean =>
  context.loop === undefined ?
    isFixableMinor(context, finding)
  : !isCriticalOrMajor(finding) && context.loop.isUnacceptedAuthored(finding);

// The finding an earlier run left under the id `entry` echoes, which the narrow
// plan carries, rebuilt as this run's; the caller adds it once it accepts the
// re-report. `entry` gives the scenario and category, as the re-report states them.
const adoptCarried = (
  context: FlowContext,
  entry: Record<string, unknown>,
  tracked: TrackedIndex | undefined
): Finding | undefined => {
  const prior = carriedFindings(context).find(
    (finding): finding is RecordFinding & {id: string} =>
      finding.id !== undefined && finding.id === entry.id
  );

  if (prior === undefined) return undefined;

  const trackedFile = trackedPath(prior.file, tracked);
  const finding: Finding = {
    ...carriedFields(prior),
    category: stringOrEmpty(entry.category) || 'defect',
    failureScenario: stringOrEmpty(entry.failure_scenario),
    ...(trackedFile === undefined ? {} : {trackedFile}),
    notes: [],
    // A settled outcome stays, and a finding parked unfixed stays open: only a
    // fixed one reopens as a fix that did not hold.
    outcome: prior.outcome ?? 'open',
  };
  const kept = keptForFix(context, finding, prior);

  finding.failureScenario ||= kept.failure_scenario ?? '';
  finding.notes = carriedNotes(kept, 'an earlier run');

  // In the full loop a deferred one re-reported is settled again. Any other
  // flow keeps it deferred: it is already tracked work.
  if (finding.outcome === 'deferred' && context.loop !== undefined) {
    settleDeferredAgain(finding);
  }

  // An earlier run can leave an authored Minor `recorded` or `polish`, and the
  // full loop's judge reads only a decline made in this run. Reopen it for this
  // run to fix, unless a person accepted it: the comment lists one left as
  // needing another audit run, which this is.
  if (
    (finding.outcome === 'recorded' || finding.outcome === 'polish') &&
    isRetriedMinor(context, finding)
  ) {
    finding.outcome = 'open';
    finding.notes.push('declined in an earlier run: settled again');
  }

  // A person may have narrowed the code since the park: try the fix again. It
  // is not a fix that did not hold, which the judge counts. One a person
  // accepted stays settled: retried, it would park every later head again.
  if (finding.outcome === 'scope-exceeded') {
    const accept = matchingAccept(settlingAccepts(context.state), finding);

    if (accept === undefined) {
      finding.outcome = 'open';
      finding.notes.push('parked past its scope budget: tried again');
    } else if (accept.finding.summary !== finding.summary) {
      // Only the echoed key matched: the comment shows both summaries.
      finding.echoedAccept = accept.finding.summary;
    }
  }

  return {...finding, ...keptQuestion(prior, finding)};
};

/** What a re-report did to the finding this run already holds under its id. */
type ReReport = {
  /** This re-report brought the carried finding into the run. */
  isAdopted: boolean;
  /** The re-report names a file the original does not, and flags it. */
  isElsewhere: boolean;
  original: Finding;
};

/**
 * Takes `entry` into the finding this run already holds, or an earlier run
 * carried, under the id a scoped review echoes from its prior findings;
 * undefined when there is none, or when
 * the entry names another file without flagging security, since that is a new
 * finding under a reused id. It reopens a re-reported fixed finding, since its
 * fix did not hold, and a settled one `isReopenable` allows that it raises to
 * Critical or Major, which would otherwise stand with nothing left to act on
 * it, dropping its earlier question and challenge; a carried recorded Minor
 * reopens only when raised to Critical (an unaccepted authored one is already reopened on adoption, except a prose-check one outside the full loop), and any other keeps its outcome. An unflagged original with no file takes the re-report's. A security flag or a higher severity on the
 * re-report carries over, and neither is ever taken back; an unknown severity, or any
 * on a finding the challenger downgraded, is ignored.
 */
export const absorbReReport = (
  context: FlowContext,
  entry: Record<string, unknown>,
  tracked: TrackedIndex | undefined
): ReReport | undefined => {
  const original =
    context.state.findings.find((finding) => finding.id === entry.id) ??
    adoptCarried(context, entry, tracked);

  if (original === undefined) return undefined;

  const file = repoRelative(context, stringOrEmpty(entry.file));
  const trackedFile = trackedPath(file, tracked);
  const named = trackedFile ?? comparableFile(file);
  const originalNamed = findingFile(original);
  // A blank file on either side names no other place.
  const isElsewhere =
    named !== '' && originalNamed !== '' && named !== originalNamed;

  if (isElsewhere && entry.security !== true) return undefined;

  const isAdopted = !context.state.findings.includes(original);

  addOnce(context, original);

  const summary = stringOrEmpty(entry.summary);

  if (!isElsewhere && summary !== '' && summary !== original.summary) {
    noteOnce(original, `re-reported as: ${summary}`);
  }

  // One note per reopening: the judge counts the fixes that did not hold.
  if (original.outcome === 'fixed') {
    original.outcome = 'open';
    original.notes.push('re-reported after its fix');
  }

  // A fileless security finding covers every file; naming one would narrow it.
  if (originalNamed === '' && named !== '' && !isFlagged(original)) {
    takeFile(original, file, trackedFile);
  }

  const severity = namedSeverity(entry.severity);
  // Read before the raise: a carried recorded Minor reopens only at Critical.
  const isCarriedMinor =
    original.outcome === 'recorded' &&
    !isCriticalOrMajor(original) &&
    isCarried(context, original);

  if (
    severity !== undefined &&
    original.challenger !== 'downgrade' &&
    severities.indexOf(severity) < severities.indexOf(original.severity)
  ) {
    original.severity = severity;

    if (
      isCriticalOrMajor(original) &&
      isReopenable(original) &&
      (!isCarriedMinor || severity === 'Critical')
    ) {
      original.outcome = 'open';
      delete original.challenger;
      delete original.challengerText;
      delete original.deferral;
      delete original.isCarriedChallenged;
      delete original.isChallenged;
      delete original.question;
      delete original.refutation;
    }
  }

  takeFlags(original, entry);

  return {isAdopted, isElsewhere, original};
};
