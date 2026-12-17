/** A defect a review raises again beside the finding already tracking it: one entry is kept. */
import {carriedNotes, thisRunNotes} from './finding-notes.js';
import {isFixableMinor, isLoopAuthoredMinor} from './minor-rubric.js';
import {settleDeferredAgain} from './re-report.js';
import {LEFT_STANDING} from './review-scope.js';
import type {Finding, FlowContext, Severity} from './state.js';
import {
  isAbandonedFixNote,
  isCriticalOrMajor,
  isFixerNote,
  severities,
} from './state.js';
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

// Whether `prior` gives way to `raised`: to a Critical or Major raise still open,
// and to a Minor one when a fix round takes the raise and will not take `prior`.
// A Critical or Major `prior` never gives way to a Minor raise. Nor, outside the
// full loop, does a deferred one or a tried one (`isTriedMinor`).
const isRaiseTaken = (
  context: FlowContext,
  {prior, raised}: {prior: Finding; raised: Finding}
): boolean => {
  if (isCriticalOrMajor(raised)) return raised.outcome === 'open';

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

const moreSevere = (one: Severity, other: Severity): Severity =>
  severities.indexOf(one) < severities.indexOf(other) ? one : other;

// `prior` gives way to the raise, which this run settles. A Critical or Major
// raise takes the more severe of the two severities, unless the challenger
// lowered it.
const takeRaise = (
  {loop}: FlowContext,
  {prior, raised}: {prior: Finding; raised: Finding}
): void => {
  const fixerNotes = prior.notes.filter(isFixerNote);

  if (loop === undefined && fixerNotes.length > 0) {
    raised.notes.unshift(...carriedNotes({notes: fixerNotes}, prior.id));
  }

  raised.notes.push(
    `raises again ${prior.id}, ${prior.outcome === 'deferred' ? 'deferred' : 'left standing'} in an earlier run`
  );

  if (!isCriticalOrMajor(raised)) return;

  raised.replaced = prior;

  if (raised.challenger !== 'downgrade') {
    raised.severity = moreSevere(raised.severity, prior.severity);
  }
};

// `prior` absorbs the raise and stays the one entry tracking the defect; a
// deferred one the full loop takes is settled again with the raise.
const absorbRaise = (
  context: FlowContext,
  {prior, raised}: {prior: Finding; raised: Finding}
): void => {
  if (prior.outcome === 'deferred' && isLoopAuthoredMinor(context, prior)) {
    settleDeferredAgain(prior);
  }

  prior.notes.push(`raised again as ${raised.id}`);

  // Only a sibling this run leaves alone gets here at Critical or Major, and it
  // is recorded: any other outcome of `prior` could park the run at its severity.
  if (isCriticalOrMajor(raised)) {
    prior.isSibling = true;
    prior.outcome = 'recorded';
    delete prior.deferral;
    prior.severity = moreSevere(raised.severity, prior.severity);
  }

  if (prior.failureScenario === '') {
    prior.failureScenario = raised.failureScenario;
  }

  // A record that kept no category leaves the carried one the default.
  if (prior.category === 'defect' && raised.category !== '') {
    prior.category = raised.category;
  }
};

// Settles one raise of `prior` and returns the finding the caller drops.
const foldOne = (
  context: FlowContext,
  pair: {prior: Finding; raised: Finding}
): Finding => {
  if (isRaiseTaken(context, pair)) {
    takeRaise(context, pair);

    return pair.prior;
  }

  absorbRaise(context, pair);

  return pair.raised;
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
 * each one in `found` that raises a `carried` one again (`isFoldable`), folded
 * into it, or a carried one the raise replaces. A raise is the same file, line
 * and summary, the line counted in text unchanged between the two raises; never
 * a security one, since the carried finding is not security. Any other stays
 * its own entry, the safe side: a second fix entry, never a lost finding.
 */
const foldReRaised = (
  context: FlowContext,
  found: readonly Finding[],
  carried: readonly Finding[]
): Set<Finding> => {
  const folded = new Set<Finding>();
  const raises = found.filter(
    (raised) =>
      !raised.isSecurity &&
      raised.isFlaggedSecurity !== true &&
      raised.line !== undefined &&
      raised.raisedAt !== undefined &&
      !carried.includes(raised)
  );

  for (const raised of raises) {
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
 * `dropReRaised` for the Critical and Major raises in `found`, once challenged,
 * so a refuted one leaves the carried finding as it was. One the challenger
 * lowered to Minor folds as a Minor raise does. None folds in the full loop.
 */
export const dropChallenged = (
  context: FlowContext,
  found: readonly Finding[],
  carried: readonly Finding[]
): ((finding: Finding) => boolean) =>
  dropReRaised(
    context,
    context.loop === undefined ?
      found.filter(
        ({isSibling, outcome}) =>
          outcome === 'open' || (outcome === 'recorded' && isSibling === true)
      )
    : [],
    carried
  );

/** Puts back the carried finding a raise replaced, once the raise is refuted. */
export const restoreReplaced = (
  {state}: Pick<FlowContext, 'state'>,
  raised: Finding
): void => {
  if (raised.replaced === undefined) return;

  state.findings.push(raised.replaced);
  delete raised.replaced;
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

  return found.filter(
    dropReRaised(
      context,
      found.filter((finding) => !isCriticalOrMajor(finding)),
      tried
    )
  );
};
