/** Undoing a line-limit split, so that a bad one never costs the fix it was made for. */
import {FixAbandoned} from './fix-abandoned.js';
import {exemptFromLimit} from './fix-exempt.js';
import type {TooLong} from './fix-length.js';
import type {FixSession, SplitRestorePoint} from './fix-session.js';
import {
  listTreeChanges,
  restoreFromTree,
  workingTreeId,
} from './fix-session.js';
import {logEvent} from './state.js';

/** What undoing a split asked for now would put back. */
export const restorePointOf = (session: FixSession): SplitRestorePoint => ({
  hasUsedVerifierRetry: session.hasUsedVerifierRetry,
  result: session.context.effects.readFile(session.resultFile) ?? '',
  tree: workingTreeId(session, `split-${session.attempts}-before`),
  undoneIds: [...(session.undoneIds ?? [])],
});

/**
 * Puts the fix back as it was before its first standing split, then exempts the
 * files the splits were for. What followed from a split goes back with it: the
 * release manifest's answer, the rebuilt bundles and the declared new files.
 */
export const undoSplit = (
  session: FixSession,
  {
    files,
    reason,
    restorePoint,
  }: {
    files: readonly TooLong[];
    reason: string;
    restorePoint: SplitRestorePoint;
  }
): void => {
  const {attempts, context, resultFile, round} = session;
  const now = workingTreeId(session, `split-${attempts}-undone`);
  const listed = listTreeChanges(context, restorePoint.tree, now);

  if ('error' in listed) {
    throw new FixAbandoned(
      `line limit: git could not list the split to undo: ${listed.error}`,
      'git could not list what to undo of a line-limit split'
    );
  }

  restoreFromTree(session, restorePoint.tree, listed.paths);

  context.effects.writeFile(resultFile, restorePoint.result);
  session.hasUsedVerifierRetry = restorePoint.hasUsedVerifierRetry;
  // A fix the split's repair undid is back with the tree.
  session.undoneIds = new Set(restorePoint.undoneIds);
  session.isSplitUndone = true;
  session.split = undefined;
  logEvent(context, {
    kind: 'fix-split-undone',
    reason: reason.slice(0, 400),
    round,
  });
  exemptFromLimit(session, files);
};

/** Undoes every split that stands and exempts the files they were made for. */
export const undoSplits = (session: FixSession, reason: string): void => {
  const {split} = session;

  if (split !== undefined) undoSplit(session, {...split, reason});
};

/**
 * Why the splits that stand can no longer be trusted, or undefined: a file one
 * changed or made differs from the tree the last one left. A repair made since
 * could rewrite it, the pure-move check does not run again, and the scope budget
 * skips the new files.
 */
export const changedSinceSplit = (session: FixSession): string | undefined => {
  const {attempts, context, split} = session;

  if (split === undefined) return undefined;

  const {created, files, tree} = split;
  const now = workingTreeId(session, `split-${attempts}-kept`);
  const listed = listTreeChanges(context, tree, now);

  if ('error' in listed) {
    return `git could not list the changes since the split: ${listed.error}`;
  }

  const kept = [...created, ...files.map(({file}) => file)];
  const changed = listed.paths.find((file) => kept.includes(file));

  return changed === undefined ? undefined : (
      `${changed} changed after its split was checked`
    );
};
