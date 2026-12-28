/**
 * What a fixer undid to get a failing gate step past: which entry it gave up,
 * and whether the undo changed a file of a fix that stays.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import {findingClass, isFixEntry} from './fix-entry.js';
import {generatedPaths, isRebuiltBy} from './fix-generated.js';
import type {FixerEntry, FixSession} from './fix-session.js';
import {
  changedPaths,
  listTreeChanges,
  readResult,
  restoreFromTree,
  writeWorkingTree,
} from './fix-session.js';
import {logEvent} from './state.js';

/** The entries and the tree a gate repair starts from. */
export type BeforeRepair = {
  entries: readonly FixerEntry[];
  /** Undefined with fewer than two standing fixes, or when git could not write it, which abandons a round that undoes one of several. */
  tree?: string;
};

const claimedPaths = (session: FixSession, entry: FixerEntry): string[] =>
  entry.changedPaths.length > 0 ?
    entry.changedPaths
  : session.targets
      .filter((target) => findingClass(target) === entry.findingClass)
      .map(({file, trackedFile}) => trackedFile ?? file);

/** The entries of the round's fixes that no drop has taken out. */
export const standingFixes = (session: FixSession): FixerEntry[] => {
  const dropped = new Set(session.dropped?.findings.map(findingClass));

  return (readResult(session)?.entries ?? []).filter(
    (entry) => isFixEntry(entry) && !dropped.has(entry.findingClass)
  );
};

/** Reads what a gate repair may undo, before the fixer is asked for it. */
export const beforeRepair = (session: FixSession): BeforeRepair => {
  const entries = standingFixes(session);

  // With one fix or none, an undo leaves no other fix to lose.
  if (entries.length < 2) return {entries};

  const written = writeWorkingTree(
    session.context,
    path.join(session.folder, `index-repair-${session.attempts}`)
  );

  return 'error' in written ? {entries} : {entries, tree: written.tree};
};

// A bundle whose inputs all went back still holds the undone code, and the
// gate rebuilds it only for a changed input.
const restoreStaleBundles = (session: FixSession): void => {
  const changed = changedPaths(session.context);
  const bundles = generatedPaths(session.context, changed);

  if (bundles === undefined) {
    const reason = 'git could not read which changed files are generated';

    throw new FixAbandoned(`gate: ${reason}`, reason);
  }

  const sources = changed.filter((file) => !bundles.includes(file));
  const stale = bundles.filter((bundle) => !isRebuiltBy(bundle, sources));

  if (stale.length > 0) restoreFromTree(session, 'HEAD', stale);
};

// A fix an earlier repair undid and a later one made again stands.
const forgetRemade = (
  {targets, undoneIds}: FixSession,
  entries: readonly FixerEntry[]
): void => {
  const remade = new Set(
    entries
      .filter((entry) => entry.disposition === 'fixed')
      .map((entry) => entry.findingClass)
  );

  for (const target of targets) {
    if (remade.has(findingClass(target))) undoneIds?.delete(target.id);
  }
};

/**
 * Adds the findings whose fix a gate repair undid since `entries` stood to the
 * session's `undoneIds`, and returns them with their classes.
 */
export const recordUndone = (
  session: FixSession,
  entries: readonly FixerEntry[]
): {undoneClasses: Set<string>; undoneIds: string[]} => {
  const now = readResult(session)?.entries ?? [];
  forgetRemade(session, now);

  const undoneClasses = new Set(
    entries
      .map((entry) => entry.findingClass)
      .filter((name) =>
        now.some(
          (entry) =>
            entry.findingClass === name && entry.disposition === 'cannot_fix'
        )
      )
  );
  const undoneIds = session.targets
    .filter((target) => undoneClasses.has(findingClass(target)))
    .map(({id}) => id);

  session.undoneIds = new Set([...(session.undoneIds ?? []), ...undoneIds]);

  return {undoneClasses, undoneIds};
};

/**
 * After a gate repair: puts back to HEAD each file only an undone entry
 * claimed. A round without security tests goes on when the undo changed no file
 * that another fix claimed or its finding cites. Otherwise, or when that cannot be told, it
 * abandons the fix with an `undone-fix` guard naming the undone findings, so
 * the round can run again without them.
 */
export const settleUndone = (
  session: FixSession,
  {entries, tree}: BeforeRepair
): void => {
  const {attempts, context, folder, hasSecurityWork, round, targets, writers} =
    session;
  const {undoneClasses, undoneIds} = recordUndone(session, entries);

  if (undoneClasses.size === 0) return;

  const abandon = (shownReason: string, message = shownReason): FixAbandoned =>
    new FixAbandoned(`gate: ${message}`, shownReason, {
      findingIds: undoneIds,
      kind: 'undone-fix',
    });

  // A security test written for the round would stay without the code it
  // proves, so the round resets with its tests, as `planDrop` refuses to
  // separate a fix here.
  if (hasSecurityWork === true || writers.size > 0) {
    throw abandon('a fix could not be undone apart from its security tests');
  }

  // Both lists, since an entry's claims can change with the repair.
  const kept = [...entries, ...standingFixes(session)].filter(
    (entry) => !undoneClasses.has(entry.findingClass)
  );
  const keptPaths = new Set(
    kept.flatMap((entry) => claimedPaths(session, entry))
  );
  const changed = new Set(changedPaths(context));
  const left = entries
    .filter((entry) => undoneClasses.has(entry.findingClass))
    .flatMap((entry) => claimedPaths(session, entry))
    .filter((file) => !keptPaths.has(file) && changed.has(file));

  try {
    if (left.length > 0) {
      restoreFromTree(session, 'HEAD', [...new Set(left)]);
    }

    restoreStaleBundles(session);
  } catch (error) {
    throw error instanceof FixAbandoned ?
        abandon(error.shownReason, error.message)
      : error;
  }

  if (kept.length > 0) {
    const written = writeWorkingTree(
      context,
      path.join(folder, `index-undone-${attempts}`)
    );
    const undo =
      tree === undefined || 'error' in written ?
        undefined
      : listTreeChanges(context, tree, written.tree);

    if (undo === undefined || 'error' in undo) {
      throw abandon('git could not show what an undone fix took with it');
    }

    const keptClasses = new Set(kept.map((entry) => entry.findingClass));
    const cited = targets
      .filter((target) => keptClasses.has(findingClass(target)))
      .map(({file, trackedFile}) => trackedFile ?? file);

    if (
      undo.paths.some((file) => keptPaths.has(file) || cited.includes(file))
    ) {
      throw abandon('an undone fix shared a file with a kept one');
    }
  }

  logEvent(context, {
    kind: 'fix-undone',
    round,
    undone: [...undoneClasses].join(', '),
  });
};
