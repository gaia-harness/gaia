/** A defect a review raises again beside the finding already tracking it: one entry is kept. */
import {carriedNotes, thisRunNotes} from './finding-notes.js';
import {isFixableMinor, isLoopAuthoredMinor} from './minor-rubric.js';
import {settleDeferredAgain} from './re-report.js';
import {LEFT_STANDING} from './review-scope.js';
import type {Finding, FlowContext} from './state.js';
import {isAbandonedFixNote, isCriticalOrMajor, isFixerNote} from './state.js';
import {git} from './step-helpers.js';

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

// Whether `raised` raises `entry` again: the same file, line and summary, the
// line counted in text unchanged between the two raises. Never a security one:
// the carried finding is not security.
const isSameDefect = (
  context: FlowContext,
  entry: Finding,
  raised: Finding
): boolean =>
  !raised.isSecurity &&
  raised.isFlaggedSecurity !== true &&
  raised.line !== undefined &&
  raised.raisedAt !== undefined &&
  entry.raisedAt !== undefined &&
  entry.file === raised.file &&
  entry.line === raised.line &&
  entry.summary === raised.summary &&
  isLineKept(context, entry.file, {
    since: entry.raisedAt,
    to: raised.raisedAt,
  });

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
 * folded into it, or a carried one the raise replaces. Any other stays its own
 * entry, the safe side: a second fix entry, never a lost finding.
 */
const foldReRaised = (
  context: FlowContext,
  found: readonly Finding[],
  carried: readonly Finding[]
): Set<Finding> => {
  const folded = new Set<Finding>();
  const minors = found.filter(
    (raised) => !isCriticalOrMajor(raised) && !carried.includes(raised)
  );

  for (const raised of minors) {
    const prior = carried.find(
      (entry) =>
        isFoldable(context, entry) && isSameDefect(context, entry, raised)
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
 * Ties each `carried` finding a Critical or Major in `found` raises again to
 * that raise, outside the full loop. Both entries stay in the run, since the
 * raise may yet be refuted: the next fix takes only the raise
 * (`authoredOpenMinors`), and `dropFixedTwins` settles the pair.
 */
export const tieToRaises = (
  context: FlowContext,
  found: readonly Finding[],
  carried: readonly Finding[]
): void => {
  if (context.loop !== undefined) return;

  for (const entry of carried) {
    const raise = found.find(
      (raised) =>
        isCriticalOrMajor(raised) &&
        !carried.includes(raised) &&
        isSameDefect(context, entry, raised)
    );

    if (raise !== undefined) entry.raisedAgain = raise;
  }
};

/** Drops each carried finding whose raise (`tieToRaises`) this run fixed. */
export const dropFixedTwins = ({state}: Pick<FlowContext, 'state'>): void => {
  state.findings = state.findings.filter(
    ({raisedAgain}) => raisedAgain?.outcome !== 'fixed'
  );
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
