/**
 * A fix past one finding's scope budget loses only that finding's fix when it
 * separates cleanly from the round's other fixes: its paths go back to HEAD,
 * the finding is left `scope-exceeded` (a Critical or Major parks the run at its
 * leftover park; an authored Minor is recorded, or deferred in the full loop),
 * and the other fixes go on to the gate and commit. A fix that does not separate
 * abandons the whole round, which parks when a Critical or Major is past its
 * budget. Neither parks on a finding `recordPreexisting` records.
 */
import {publicName} from './challenge.js';
import {FixAbandoned} from './fix-abandoned.js';
import {isRoundShared} from './fix-attribution.js';
import type {BudgetOverrun} from './fix-budget.js';
import {assessFixBudget, noteTooWide} from './fix-budget.js';
import {findingClass} from './fix-commit.js';
import {isRebuiltBy} from './fix-generated.js';
import {moveOutOfCheckout} from './fix-reset.js';
import type {FixSession} from './fix-session.js';
import {
  declaredPaths,
  didSecurityWork,
  listTrackedChanges,
  readResult,
  restoreFromTree,
} from './fix-session.js';
import {holdsSecurity, isHeldAsSecurity} from './run-security.js';
import type {Finding} from './state.js';
import {logEvent} from './state.js';
import {listUntrackedPaths} from './tree-check.js';

/** What a separable drop takes out of the tree. */
type Drop = {
  /** Kept findings dropped only because their entries list a reverted path. */
  chained: ReadonlySet<Finding>;
  dropped: ReadonlySet<Finding>;
  /** The CLI bundles, when no kept path rebuilds them, so they go back to HEAD. */
  generated: readonly string[];
  reverted: readonly string[];
  /** The untracked files the fixer declared nowhere, which none commits. */
  stray: readonly string[];
};

// Whose change a path holds: the entries that list it, else, for a path no
// entry lists, the budgets that cover it.
const ownersOf = (overrun: BudgetOverrun, file: string): Finding[] => {
  const claimants = overrun.claimedBy(file);

  return claimants.length > 0 ? claimants : overrun.coveredBy(file);
};

// Both listings, so a remade or stray path is never missed unchecked.
const listChanges = (
  session: FixSession
): {tracked: string[]; untracked: string[]} => {
  const tracked = listTrackedChanges(session.context);
  const untracked = listUntrackedPaths(session.context);

  if (tracked === undefined || untracked === undefined) {
    const reason = 'git could not list what the fix changed';

    throw new FixAbandoned(`fix budget: ${reason}`, reason);
  }

  return {tracked, untracked};
};

// The untracked files the fixer declared nowhere: the dropped fix may have made
// them, so none commits.
const strayPaths = (session: FixSession): string[] => {
  const {untracked} = listChanges(session);
  const declared = declaredPaths(session);

  return untracked.filter((file) => !declared.includes(file));
};

/**
 * The drop, or undefined when the fix cannot go alone and the whole round
 * must: a target the security handling holds (`isHeldAsSecurity`) or security behaviors, whose changes no entry owns;
 * a line-limit split, whose new file holds code of a file that would go back;
 * an overrun no finding claims among several; an overrun that charges no
 * finding, such as a CLI bundle alone that no in-budget source rebuilt; a
 * round-shared path a dropped finding may have changed; a path no entry lists
 * or an untracked file the fixer declared nowhere that a kept finding's
 * budget reaches; or a reverted path the budget of a kept finding reaches
 * when that finding's entry is neither a dispute nor cannot_fix, since either
 * fix may have made it. A budget that reaches the path only because the pull
 * request changed it counts there only when that finding names no file or has
 * no entry, or a kept entry lists the path. The CLI bundles are no finding's:
 * they go back to HEAD unless a kept path is one of their inputs, and then the
 * fix gate rebuilds them.
 */
const planDrop = (
  session: FixSession,
  targets: readonly Finding[],
  overrun: BudgetOverrun
): Drop | undefined => {
  const {context, hasSecurityWork, split, writers} = session;
  const {generated, overruns, paths, tooWide} = overrun;

  // A bundle no in-budget source rebuilt is charged as an overrun, often to
  // no one; it goes back to HEAD or is rebuilt, so it charges no finding.
  const charged = overruns.filter((over) => !generated.includes(over.file));

  if (
    targets.some((finding) =>
      isHeldAsSecurity(context.state.findings, finding)
    ) ||
    hasSecurityWork === true ||
    writers.size > 0 ||
    (split?.created.size ?? 0) > 0 ||
    charged.some((over) => over.isUnclaimed)
  ) {
    return undefined;
  }

  const attributed = paths.filter((file) => !generated.includes(file));
  const shared = attributed.filter((file) => isRoundShared(session, file));
  const own = attributed.filter((file) => !shared.includes(file));
  const overrunning = new Set([
    ...tooWide.map(({finding}) => finding),
    ...charged.flatMap((over) => over.findings),
  ]);

  if (overrunning.size === 0) return undefined;
  const dropped = new Set(overrunning);
  const isDropped = (finding: Finding): boolean => dropped.has(finding);

  const dispositions = new Map(
    (readResult(session)?.entries ?? []).map((entry) => [
      entry.findingClass,
      entry.disposition,
    ])
  );

  // A dispute or a cannot_fix is settled on its entry, whatever the tree
  // holds. Any other finding, one with no entry included, may have edited
  // its files, so it counts as a fix.
  const isFix = (finding: Finding): boolean => {
    const disposition = dispositions.get(findingClass(finding));

    return disposition !== 'disputed' && disposition !== 'cannot_fix';
  };

  // A kept fix that claims a reverted path goes too, since it would be left
  // half-made. A dispute or a cannot_fix stays kept, so the commit still
  // settles it.
  const grow = (): string[] => {
    const reverting = own.filter((file) =>
      ownersOf(overrun, file).some(isDropped)
    );
    const more = targets.filter(
      (finding) =>
        !isDropped(finding) &&
        isFix(finding) &&
        reverting.some((file) => overrun.claimedBy(file).includes(finding))
    );

    for (const finding of more) dropped.add(finding);

    return more.length === 0 ? reverting : grow();
  };
  const reverted = grow();

  const stray = strayPaths(session);
  const isKeptCovered = (file: string): boolean =>
    overrun.coveredBy(file).some((finding) => !isDropped(finding));

  // Only a kept fix can lose work to a path going back. Every budget holds the
  // files the pull request changed, so that alone does not make a path only
  // dropped entries list a kept fix's, unless the fix has no entry to say what
  // it edited.
  const isKeptFixCovered = (file: string): boolean => {
    const isKeptClaimed = overrun
      .claimedBy(file)
      .some((finding) => !isDropped(finding));

    return overrun
      .coveredBy(file)
      .some(
        (finding) =>
          !isDropped(finding) &&
          isFix(finding) &&
          (isKeptClaimed ||
            !dispositions.has(findingClass(finding)) ||
            overrun.isCoveredApart(finding, file))
      );
  };

  // Budgets pool across the fix's targets: a path no entry lists that a kept
  // finding's budget reaches may be that finding's work, so the drop does not
  // separate.
  const isSeparable =
    ![...own, ...stray].some(
      (file) => overrun.claimedBy(file).length === 0 && isKeptCovered(file)
    ) &&
    shared.every((file) => {
      const claimants = overrun.claimedBy(file);

      return claimants.length > 0 && !claimants.some(isDropped);
    }) &&
    !reverted.some(isKeptFixCovered);

  if (!isSeparable) return undefined;

  const keptPaths = attributed.filter((file) => !reverted.includes(file));

  return {
    chained: new Set(
      [...dropped].filter((finding) => !overrunning.has(finding))
    ),
    dropped,
    // The fix gate rebuilds the bundles when a kept path is one of their
    // inputs, which takes the dropped fix's compiled code out of them;
    // otherwise nothing rebuilds them, so they go back to HEAD.
    generated: generated.filter((bundle) => !isRebuiltBy(bundle, keptPaths)),
    reverted,
    stray,
  };
};

const noteDropped = (session: FixSession, drop: Drop): void => {
  for (const finding of drop.dropped) {
    // Published with the finding, so a note names no path: a path can be a
    // diverted security finding's.
    if (drop.chained.has(finding)) {
      // Its own fix was within budget, so it stays open rather than an accept
      // settling it as over budget.
      finding.notes.push(
        `fix ${session.round}: its fix was dropped with a fix past its scope budget, since its entry lists a file that fix changed`
      );
    } else {
      finding.outcome = 'scope-exceeded';
      finding.notes.push(
        `fix ${session.round}: its fix was dropped: it needed more than its scope budget`
      );
    }
  }
};

/**
 * Drops the fix of each target past its scope budget and returns the targets
 * whose fixes stay. Throws the whole-round abandon when no fix separates
 * cleanly, every target would go, or the kept fixes are still past a budget
 * once the drop is made.
 */
export const dropOverBudget = (
  session: FixSession,
  targets: readonly Finding[],
  options: {isAboutToCommit?: boolean} = {}
): Finding[] => {
  // Latched at the first assessment: a gate repair rewrites the result file
  // and may leave the declared behaviors out.
  session.hasSecurityWork ??=
    (readResult(session)?.securityBehaviors ?? []).length > 0;

  const first = assessFixBudget(session, targets, options);

  if (first === undefined) return [...targets];

  // A drop reads every tracked change, so a dropped finding's edit to a path
  // it never declared goes back with it rather than commit under a kept one.
  const overrun =
    options.isAboutToCommit === true ?
      first
    : (assessFixBudget(session, targets, {isAboutToCommit: true}) ?? first);

  // Settled either way below: dropped alone, or abandoned with the round.
  noteTooWide(overrun.tooWide);

  const drop = planDrop(session, targets, overrun);
  const kept = targets.filter((finding) => drop?.dropped.has(finding) !== true);

  if (drop === undefined || kept.length === 0) throw overrun.error;

  // First, since it can stop the run. A person may have saved one, so none is
  // deleted. Each of a fix's two drops has its own folder.
  const isAnyMoved = moveOutOfCheckout(
    session.context,
    {
      folder: `${session.folder}/dropped-files/${options.isAboutToCommit === true ? 'before-commit' : 'before-gate'}`,
      isFileNamed:
        !didSecurityWork(session) &&
        !holdsSecurity(session.context.state.findings),
      isFolderNamed: true,
    },
    {listed: drop.stray}
  );

  // Now, since a round abandoned below finds nothing left to report.
  if (isAnyMoved) {
    session.context.state.tests.push(
      `Fix round ${session.round} dropped part of its fix; the untracked files it did not declare were saved in the run's audit folder, where \`events.jsonl\` lists them.`
    );
  }

  // A later repair may still declare one, which `git add` would not find.
  session.removedPaths = new Set([
    ...(session.removedPaths ?? []),
    ...drop.stray,
  ]);

  for (const file of [...drop.reverted, ...drop.generated]) {
    restoreFromTree(session, 'HEAD', file);
  }

  // A kept fix that leaned on a dropped budget, or a manifest answer left for
  // a file the drop removed, is the dropped fix not separating: the round
  // goes, named for the overrun rather than for a kept finding.
  if (assessFixBudget(session, kept, options) !== undefined) {
    throw overrun.error;
  }

  session.dropped = {
    findings: [...(session.dropped?.findings ?? []), ...drop.dropped],
    paths: [...(session.dropped?.paths ?? []), ...drop.reverted],
    stray: [...(session.dropped?.stray ?? []), ...drop.stray],
  };
  noteDropped(session, drop);
  logEvent(session.context, {
    chained: [...drop.chained].map((finding) => finding.id).join(', '),
    dropped: [...drop.dropped].map((finding) => finding.id).join(', '),
    kind: 'fix-dropped',
    reverted: drop.reverted.length + drop.generated.length,
    round: session.round,
    setAside: drop.stray.length,
  });

  return kept;
};

/**
 * Abandons the round when a path a drop put back differs from HEAD again: a
 * gate repair remade a dropped fix, which would commit under a kept finding.
 * Runs before any later budget check, which would charge the remade path to
 * a kept finding instead.
 */
export const refuseRemadeDrops = (session: FixSession): void => {
  const {paths = [], stray = []} = session.dropped ?? {};

  if (paths.length === 0 && stray.length === 0) return;

  const {tracked, untracked} = listChanges(session);
  const changed = new Set([...tracked, ...untracked]);
  // A stray made again commits only once a result declares it; undeclared,
  // it may be a gate step's own output, such as a test's new snapshot.
  const declared = new Set(declaredPaths(session));
  const remade = [
    ...paths.filter((file) => changed.has(file)),
    ...stray.filter((file) => changed.has(file) && declared.has(file)),
  ];

  if (remade.length > 0) {
    // Only the findings the overrun dropped: a chained one stays open.
    const overran = (session.dropped?.findings ?? []).filter(
      (finding) => finding.outcome === 'scope-exceeded'
    );
    const [first] = overran;

    throw new FixAbandoned(
      `fix budget: a repair remade a dropped fix: ${remade.join(', ')}`,
      `a gate repair remade a fix the scope budget dropped: ${first === undefined ? 'a fix' : publicName(first)} needed more than its scope budget`,
      {findingIds: overran.map((finding) => finding.id), kind: 'fix-budget'}
    );
  }
};

/** The gate repair's note naming the dropped fixes, empty when none were. */
export const droppedNote = (session: FixSession): string => {
  const ids = (session.dropped?.findings ?? []).map((finding) => finding.id);

  return ids.length === 0 ?
      ''
    : ` The fixes for ${ids.join(', ')} were dropped, any changes they made reverted, each past its scope budget or sharing a file with one that was: do not make them again, and keep their entries in the result file unchanged.`;
};
