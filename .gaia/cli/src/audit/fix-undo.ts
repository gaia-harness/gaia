/**
 * What a fixer undid to get a failing gate step past: which entry it gave up,
 * and whether the rest of the round's fixes are still in the tree.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import {findingClass, isFixEntry} from './fix-entry.js';
import type {FixerEntry, FixSession} from './fix-session.js';
import {
  changedPaths,
  readResult,
  restoreFromTree,
  writeWorkingTree,
} from './fix-session.js';
import {hunksBetween, lineAt} from './line-shift.js';
import type {Finding} from './state.js';
import {logEvent} from './state.js';
import {gitText} from './step-helpers.js';

// The reason prefix `fixer-gate.md` and `fixer-gate-undo.md` ask for.
const UNDONE_PREFIX = 'gate:';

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
      .map(({file}) => file);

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

type Undo = {
  /** The tree once the fix is undone. */
  after: string;
  before: string;
  isUndone: (finding: Finding) => boolean;
  /** The files an undone entry claimed. */
  paths: ReadonlySet<string>;
};

// Whether the change of `finding` in `file` is gone although its entry still
// claims it. In a file an undone fix shared, each hunk that went belongs to the
// finding cited nearest to it. Two fixes in one hunk cannot be told apart, so a
// hunk that is still there in any form counts as kept.
const isChangeLost = (
  session: FixSession,
  finding: Finding,
  {file, undo}: {file: string; undo: Undo}
): boolean => {
  const {context, targets} = session;
  const before = hunksBetween(context, {file, from: 'HEAD', to: undo.before});

  if (before?.length === 0) return false;

  const after = hunksBetween(context, {
    file,
    from: 'HEAD',
    to: undo.after,
  });

  if (before === undefined || after === undefined || after.length === 0) {
    return true;
  }

  if (!undo.paths.has(file)) return false;

  const head = gitText(context, 'rev-parse', 'HEAD');
  const cited = targets.flatMap((target) => {
    const line =
      target.file === file ?
        lineAt(context, {raisedAt: head, ...target}, head)
      : undefined;

    return line === undefined ? [] : [{line, target}];
  });
  const gone = before.filter(
    ({removed, start}) =>
      !after.some(
        (other) =>
          other.start <= start + removed && start <= other.start + other.removed
      )
  );

  return gone.some(({removed, start}) => {
    const distances = cited.map(({line, target}) => ({
      distance: Math.max(start - line, line - (start + removed), 0),
      target,
    }));
    const nearest = Math.min(...distances.map(({distance}) => distance));

    return (
      distances.some(
        ({distance, target}) => distance === nearest && target === finding
      ) &&
      !distances.some(
        ({distance, target}) => distance === nearest && undo.isUndone(target)
      )
    );
  });
};

/**
 * After a gate repair: puts back to HEAD each file only an undone entry
 * claimed, and marks every other finding whose change went with it
 * (`FixSession.lostToUndo`), which the commit then leaves open instead of
 * fixed.
 */
export const settleUndone = (
  session: FixSession,
  {entries, tree}: BeforeRepair
): void => {
  const now = readResult(session)?.entries ?? [];
  const undone = entries.filter((entry) =>
    now.some(
      ({disposition, findingClass: name, reason}) =>
        name === entry.findingClass &&
        disposition === 'cannot_fix' &&
        reason.trimStart().startsWith(UNDONE_PREFIX)
    )
  );

  if (undone.length === 0) return;

  const kept = standingFixes(session);
  const keptPaths = new Set([
    ...kept.flatMap((entry) => claimedPaths(session, entry)),
    ...entries
      .filter((entry) => !undone.includes(entry))
      .flatMap((entry) => claimedPaths(session, entry)),
  ]);
  const paths = new Set(
    undone.flatMap((entry) => claimedPaths(session, entry))
  );
  const changed = changedPaths(session.context);
  const left = [...paths].filter(
    (file) => !keptPaths.has(file) && changed.includes(file)
  );

  if (left.length > 0) restoreFromTree(session, 'HEAD', left);

  if (undone.length === entries.length) return;

  const written = writeWorkingTree(
    session.context,
    path.join(session.folder, `index-undone-${session.attempts}`)
  );

  if (tree === undefined || 'error' in written) {
    const reason = 'git could not show what an undone fix took with it';

    throw new FixAbandoned(`gate: ${reason}`, reason);
  }

  const undoneClasses = new Set(undone.map((entry) => entry.findingClass));
  const undo: Undo = {
    after: written.tree,
    before: tree,
    isUndone: (finding) => undoneClasses.has(findingClass(finding)),
    paths,
  };

  const lost = session.lostToUndo ?? new Set<Finding>();

  for (const finding of session.targets) {
    const entry = kept.find(
      (one) => one.findingClass === findingClass(finding)
    );

    if (
      entry !== undefined &&
      claimedPaths(session, entry).some((file) =>
        isChangeLost(session, finding, {file, undo})
      )
    ) {
      lost.add(finding);
    }
  }

  session.lostToUndo = lost;
  logEvent(session.context, {
    kind: 'fix-undone',
    lost: [...lost].map(({id}) => id).join(', '),
    round: session.round,
    undone: undone.map((entry) => entry.findingClass).join(', '),
  });
};
