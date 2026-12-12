/** A reviewer's cited file as a repository-relative path. */
import {realpathSync} from 'node:fs';
import path from 'node:path';
import type {FlowContext} from './state.js';

// The path resolved and, when it exists, its real path: a root with a
// trailing slash, or a checkout reached through a symlink, is otherwise
// missed and the next root matches.
const spellings = (file: string): string[] => {
  const normal = path.resolve(file);

  try {
    return [normal, realpathSync(file)];
  } catch {
    return [normal];
  }
};

// A reviewer may cite a file by its absolute path, under the audited
// worktree or under the main checkout, and the fix verifier refuses an
// absolute path. The worktree root is tried first: it sits inside the main
// checkout, so the other order would leave `.claude/worktrees/<name>/` on.
export const repoRelative = (
  {mainRoot, root}: FlowContext,
  cited: string
): string => {
  // A leading space would hide an absolute path from the check below.
  const file = cited.trim();

  if (!path.isAbsolute(file)) return file;

  const candidates = spellings(file);

  for (const checkout of [root, mainRoot]) {
    for (const prefix of spellings(checkout)) {
      const inside = candidates.find((candidate) =>
        candidate.startsWith(`${prefix}/`)
      );

      if (inside !== undefined) return inside.slice(prefix.length + 1);
    }
  }

  return file;
};
