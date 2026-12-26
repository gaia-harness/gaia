/** What the paths a fix declared reach in the tree. */
import type {FixSession} from './fix-session.js';
import {declaredPaths, untrackedPaths} from './fix-session.js';
import {listUntrackedPaths} from './tree-check.js';

/**
 * The untracked files nobody declared, which a person may have made. One that a
 * declared folder or glob covers is left out: the commit would stage it, but the
 * budget check charges only exact paths, so the verifier must still refuse it.
 */
export const undeclaredUntracked = (session: FixSession): string[] => {
  const untracked = untrackedPaths(session.context);
  const declared = declaredPaths(session);

  if (declared.length === 0) return untracked;

  const covered = listUntrackedPaths(session.context, declared);

  // Unlisted, none is known to be uncovered, so the verifier judges them all.
  if (covered === undefined) return [];

  const staged = new Set(covered);

  return untracked.filter((file) => !staged.has(file));
};
