/**
 * A fix past one finding's scope budget loses only that finding's fix: its
 * paths go back to HEAD, the finding is left `scope-exceeded` for the run's
 * leftover park, and the round's other fixes go on to the gate and commit.
 */
import type {BudgetOverrun} from './fix-budget.js';
import {
  assessFixBudget,
  checkFixBudget,
  isRoundShared,
  noteTooWide,
} from './fix-budget.js';
import type {FixSession} from './fix-session.js';
import {readResult, restoreFromTree} from './fix-session.js';
import type {Finding} from './state.js';
import {logEvent} from './state.js';

// The paths dropping `dropped` puts back: each overrun, each path a dropped
// entry lists, and a path no entry lists that a dropped finding's budget
// covers. A path shared by the round goes back only when every entry that
// lists it is dropped, so a drop never takes a kept finding with it there.
const revertedPaths = (
  session: FixSession,
  overrun: BudgetOverrun,
  dropped: ReadonlySet<Finding>
): string[] => {
  const isDropped = (finding: Finding): boolean => dropped.has(finding);

  return overrun.paths.filter((file) => {
    if (overrun.overruns.some((over) => over.file === file)) return true;

    const claimants = overrun.claimedBy(file);
    const isShared = isRoundShared(session, file);

    if (claimants.length > 0) {
      return isShared ? claimants.every(isDropped) : claimants.some(isDropped);
    }

    return !isShared && overrun.coveredBy(file).some(isDropped);
  });
};

/**
 * The findings whose fixes go, or undefined when no fix can go alone and the
 * whole round must: an overrun path no finding claims among several, a
 * security target, whose repair the fixer may list under another entry, or
 * security behaviors, which no entry owns. A kept finding whose entry lists a
 * path the drop puts back goes too, since its fix would be left half-made.
 */
const dropSet = (
  session: FixSession,
  targets: readonly Finding[],
  overrun: BudgetOverrun
): Set<Finding> | undefined => {
  if (
    targets.some((finding) => finding.isSecurity) ||
    (readResult(session)?.securityBehaviors ?? []).length > 0 ||
    overrun.overruns.some((over) => over.isUnclaimed)
  ) {
    return undefined;
  }

  const dropped = new Set([
    ...overrun.tooWide.map(({finding}) => finding),
    ...overrun.overruns.flatMap((over) => over.findings),
  ]);
  let isGrowing = true;

  while (isGrowing) {
    const reverted = revertedPaths(session, overrun, dropped).filter(
      (file) => !isRoundShared(session, file)
    );
    const more = targets.filter(
      (finding) =>
        !dropped.has(finding) &&
        reverted.some((file) => overrun.claimedBy(file).includes(finding))
    );

    for (const finding of more) dropped.add(finding);
    isGrowing = more.length > 0;
  }

  return dropped;
};

/**
 * Drops the fix of each target past its scope budget and returns the targets
 * whose fixes stay. Throws the whole-round abandon when no fix can go alone,
 * every target would go, or the tree is still past a kept target's budget
 * once the drop is made.
 */
export const dropOverBudget = (
  session: FixSession,
  targets: readonly Finding[],
  options: {isAboutToCommit?: boolean} = {}
): Finding[] => {
  const overrun = assessFixBudget(session, targets, options);

  if (overrun === undefined) return [...targets];

  // Settled either way below: dropped alone, or abandoned with the round.
  noteTooWide(overrun);

  const dropped = dropSet(session, targets, overrun);
  const kept = targets.filter((finding) => dropped?.has(finding) !== true);

  if (dropped === undefined || kept.length === 0) throw overrun.error;

  const reverted = revertedPaths(session, overrun, dropped);

  for (const file of reverted) restoreFromTree(session, 'HEAD', file);

  for (const finding of dropped) {
    finding.outcome = 'scope-exceeded';
    // Published with the finding, so it names no path: a path can be a
    // diverted security finding's.
    finding.notes.push(
      `fix ${session.round}: its fix needed more than its scope budget and was dropped; the round's other fixes were kept`
    );
  }

  logEvent(session.context, {
    dropped: [...dropped].map((finding) => finding.id).join(', '),
    kind: 'fix-dropped',
    reverted: reverted.length,
    round: session.round,
  });
  checkFixBudget(session, kept, options);

  return kept;
};
