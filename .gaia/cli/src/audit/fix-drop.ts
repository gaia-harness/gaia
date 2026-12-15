/**
 * A fix past one finding's scope budget loses only that finding's fix: its
 * paths go back to HEAD, the finding is left `scope-exceeded` for the run's
 * leftover park, and the round's other fixes go on to the gate and commit.
 */
import {FixAbandoned} from './fix-abandoned.js';
import type {BudgetOverrun} from './fix-budget.js';
import {
  assessFixBudget,
  checkFixBudget,
  isRoundShared,
  noteTooWide,
} from './fix-budget.js';
import type {FixSession} from './fix-session.js';
import {
  listTrackedChanges,
  listUntrackedPaths,
  readResult,
  restoreFromTree,
} from './fix-session.js';
import type {Finding} from './state.js';
import {logEvent} from './state.js';

// The paths dropping `dropped` puts back: each overrun, each path a dropped
// entry lists, and a path no entry lists that only dropped findings' budgets
// cover. A path shared by the round goes back only when every entry that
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

    const covering = overrun.coveredBy(file);

    return !isShared && covering.length > 0 && covering.every(isDropped);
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
  const first = assessFixBudget(session, targets, options);

  if (first === undefined) return [...targets];

  // A drop reads every tracked change, so a dropped finding's edit to a path
  // it never declared goes back with it rather than commit under a kept one.
  const overrun =
    options.isAboutToCommit === true ?
      first
    : (assessFixBudget(session, targets, {isAboutToCommit: true}) ?? first);

  // Settled either way below: dropped alone, or abandoned with the round.
  noteTooWide(overrun);

  const dropped = dropSet(session, targets, overrun);
  const kept = targets.filter((finding) => dropped?.has(finding) !== true);

  if (dropped === undefined || kept.length === 0) throw overrun.error;

  const reverted = revertedPaths(session, overrun, dropped);

  for (const file of reverted) restoreFromTree(session, 'HEAD', file);

  session.dropped = {
    findings: [...(session.dropped?.findings ?? []), ...dropped],
    paths: [...(session.dropped?.paths ?? []), ...reverted],
  };

  for (const finding of dropped) {
    finding.outcome = 'scope-exceeded';
    // Published with the finding, so it names no path: a path can be a
    // diverted security finding's.
    finding.notes.push(
      `fix ${session.round}: its fix was dropped: it needed more than its scope budget, or shared a path with a dropped fix`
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

/**
 * Abandons the round when a path a drop put back differs from HEAD again: a
 * gate repair remade a dropped fix, which would commit under a kept finding.
 */
export const refuseRemadeDrops = (session: FixSession): void => {
  const paths = session.dropped?.paths ?? [];

  if (paths.length === 0) return;

  const tracked = listTrackedChanges(session.context);
  const untracked = listUntrackedPaths(session.context);
  // Unlisted, every dropped path counts as remade: none may commit unchecked.
  const changed =
    tracked === undefined || untracked === undefined ?
      undefined
    : new Set([...tracked, ...untracked]);
  const remade = paths.filter(
    (file) => changed === undefined || changed.has(file)
  );

  if (remade.length > 0) {
    throw new FixAbandoned(
      `fix budget: a repair remade a dropped fix: ${remade.join(', ')}`,
      'a gate repair remade a fix the scope budget dropped'
    );
  }
};

/** The gate repair's note naming the dropped fixes, empty when none were. */
export const droppedNote = (session: FixSession): string => {
  const ids = (session.dropped?.findings ?? []).map((finding) => finding.id);

  return ids.length === 0 ?
      ''
    : ` The fixes for ${ids.join(', ')} went past their scope budget and were reverted: do not make them again.`;
};
