/** A Minor a review raises again beside the finding already tracking its defect: one entry is kept. */
import {isSameContent} from './accept.js';
import {
  carriedNotes,
  isAbandonedFixNote,
  isFixerNote,
  thisRunNotes,
} from './finding-notes.js';
import {addFixFiles} from './fix-files.js';
import {lineAt} from './line-shift.js';
import {isFixableMinor, isSecurityHeld} from './minor-rubric.js';
import {LEFT_STANDING} from './review-scope.js';
import {isTrackedSpelling} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor} from './state.js';
import {git, isSecurityCategory} from './step-helpers.js';
import {isUnnoticed} from './unnoticed-minor.js';

/**
 * Whether `raised` cites the line `entry` does, each counted in the commit that
 * raised it. Two that cite no line cite the same one. In two commits, both must
 * cite the tracked file exactly: git answers "unchanged" for a path it does not
 * know.
 */
export const isSameLine = (
  context: FlowContext,
  entry: Finding,
  raised: Finding
): boolean => {
  const {file, line, raisedAt: from} = entry;
  const {raisedAt: to} = raised;

  if (line === undefined) return raised.line === undefined;

  if (from === undefined || to === undefined) return false;

  if (from === to) return line === raised.line;

  if (!isTrackedSpelling(entry) || !isTrackedSpelling(raised)) return false;

  if (
    git(context, 'diff', '--quiet', from, to, '--', `:(literal)${file}`)
      .exitCode === 0
  ) {
    return line === raised.line;
  }

  return (
    raised.line !== undefined && lineAt(context, entry, to) === raised.line
  );
};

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

// Whether `raised` takes the place of `prior`: a fix round takes it and will not
// take `prior`, or it claims a broken requirement against a listed one. A
// Critical or Major never gives way to the Minor raise. A deferred one stays
// deferred, and a tried one (`isTriedMinor`) keeps its entry.
const isRaiseTaken = (
  context: FlowContext,
  {prior, raised}: {prior: Finding; raised: Finding}
): boolean => {
  if (isCriticalOrMajor(prior)) return false;

  // Only a requirement it breaks, or a security category, says more than the
  // review that recorded it. A requirement claim is checked later, which is what
  // lets a fix take a line the pull request did not write.
  if (isUnnoticed(prior)) {
    return raised.requirement !== undefined || isSecurityCategory(raised);
  }

  return (
    isFixableMinor(context, raised) &&
    prior.outcome !== 'deferred' &&
    !isTriedMinor(context, prior) &&
    (prior.outcome !== 'open' || !isFixableMinor(context, prior))
  );
};

// One defect breaks one requirement, which is checked once: whichever of the two
// stays has what is known of it. A settled `prior` is never checked again, so it
// takes no claim from the raise.
const shareRequirement = (prior: Finding, raised: Finding): void => {
  if (prior.isRequirementRejected === true) {
    delete raised.requirement;
    raised.isRequirementRejected = true;

    return;
  }

  raised.requirement ??= prior.requirement;

  if (prior.outcome === 'open') prior.requirement ??= raised.requirement;

  if (
    prior.admittedAs === 'requirement' &&
    prior.requirement?.text === raised.requirement?.text
  ) {
    raised.admittedAs = prior.admittedAs;
  }
};

// Settles one raise of `prior` and returns the finding the caller drops. When
// `isRaiseTaken`, `prior` gives way to the raise, so the defect is fixed in this
// run; any other absorbs the raise and stays the one entry tracking the defect.
const foldOne = (
  context: FlowContext,
  {prior, raised}: {prior: Finding; raised: Finding}
): Finding => {
  shareRequirement(prior, raised);

  if (isRaiseTaken(context, {prior, raised})) {
    const fixerNotes = prior.notes.filter(isFixerNote);

    if (fixerNotes.length > 0) {
      raised.notes.unshift(...carriedNotes({notes: fixerNotes}, prior.id));
    }

    // A raise that names no class has the default.
    if (raised.category === 'defect') raised.category = prior.category;

    raised.notes.push(
      `raises again ${prior.id}, left standing in an earlier run`
    );

    return prior;
  }

  prior.notes.push(`raised again as ${raised.id}`);

  // A line counts only in the commit that raised it, so the two move together.
  if (prior.line !== raised.line) {
    prior.line = raised.line;
    prior.raisedAt = raised.raisedAt;
  }

  if (prior.failureScenario === '') {
    prior.failureScenario = raised.failureScenario;
  }

  // A record that kept no category leaves the carried one the default.
  if (prior.category === 'defect' && raised.category !== '') {
    prior.category = raised.category;
  }

  addFixFiles(prior, raised.fixFiles);

  return raised;
};

// Whether `raised` raises `entry` again: the same content (`isSameContent`) and
// line. Never one the security handling holds.
const isSameDefect = (
  context: FlowContext,
  entry: Finding,
  raised: Finding
): boolean =>
  !isSecurityHeld(context, raised, entry) &&
  raised.isFlaggedSecurity !== true &&
  isSameContent(entry, raised) &&
  isSameLine(context, entry, raised);

const isFoldable = ({outcome}: Finding): boolean =>
  outcome === 'open' ||
  outcome === 'deferred' ||
  LEFT_STANDING.includes(outcome);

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
      (entry) => isFoldable(entry) && isSameDefect(context, entry, raised)
    );

    if (prior !== undefined) folded.add(foldOne(context, {prior, raised}));
  }

  return folded;
};

/**
 * Drops each of `dropped` from the run. Returns whether a finding is still held,
 * for the caller's own lists.
 */
export const dropFindings = (
  {state}: Pick<FlowContext, 'state'>,
  dropped: ReadonlySet<Finding>
): ((finding: Finding) => boolean) => {
  const isKept = (finding: Finding): boolean => !dropped.has(finding);

  state.findings = state.findings.filter(isKept);

  return isKept;
};

/** `dropFindings` of each finding `foldReRaised` gives. */
export const dropReRaised = (
  context: FlowContext,
  found: readonly Finding[],
  carried: readonly Finding[]
): ((finding: Finding) => boolean) =>
  dropFindings(context, foldReRaised(context, found, carried));

/**
 * A review's `found`, less each Minor that raises again one already tried
 * (`isTriedMinor`), which is dropped from the run too: the earlier entry keeps
 * tracking it, and `authoredOpenMinors` and `sharedAbandonMinors` say whether a
 * fix takes that one again.
 */
export const foldTriedMinors = (
  context: FlowContext,
  found: Finding[]
): Finding[] => {
  const {state} = context;
  const tried = state.findings.filter(
    (finding) => !found.includes(finding) && isTriedMinor(context, finding)
  );

  return found.filter(dropReRaised(context, found, tried));
};
