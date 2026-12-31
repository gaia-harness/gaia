/**
 * `gaia audit exempt --root <abs worktree> --base <commit> --head <commit>`:
 * whether every change from `base`, the merge base, to `head` is to comments,
 * docs or plain class names, so the pull request may merge with no audit and
 * no review. The merge gate runs it itself, so it takes every path list from
 * `base`, and the checkout's own copies can only add to them: a branch cannot
 * exempt itself. It makes no model or GitHub call and leaves nothing behind.
 *
 * A file is exempt only when it is proven to be (`unread-proof.ts`), and one
 * unproven file leaves the whole pull request on its usual route.
 *
 * Prints `exempt <head>` and exits 0; prints `not exempt: <why>`, for the first
 * unproven file, and exits 1; or exits 2 when it cannot answer.
 */
import {tmpdir} from 'node:os';
import path from 'node:path';
import {structuredError} from '../stderr.js';
import type {Effects} from './effects.js';
import {materializeMachinery} from './machinery.js';
import {git, headCommit, mktempDirectory} from './step-helpers.js';
import {listed, whyUnread} from './unread-proof.js';

export const EXEMPT_EXIT = {exempt: 0, refused: 2, unproven: 1} as const;

type Options = {base: string; head: string; root: string};

type Tree = Options & {effects: Effects};

// A submodule a setting hides from the diff is a change nobody would be told of.
const changedFiles = (tree: Tree): string[] =>
  listed(tree, 'diff-tree', [
    '-r',
    '--name-only',
    '--no-renames',
    '--ignore-submodules=none',
    tree.base,
    tree.head,
  ]);

/** Runs `check` with a temp folder that goes away with it. */
const withTemporaryFolder = <Result>(
  effects: Effects,
  check: (folder: string) => Result
): Result => {
  // With no listener, SIGINT or SIGTERM exits Node without running the
  // `finally` blocks, which would leave the folder behind.
  const releaseSignals = effects.onSignal(() => {});

  try {
    const folder = mktempDirectory(
      effects,
      path.join(tmpdir(), 'gaia-audit-exempt.XXXXXXXX')
    );

    if (folder === undefined) throw new Error('could not make a temp folder');

    try {
      return check(folder);
    } finally {
      if (effects.run('rm', ['-rf', folder]).exitCode !== 0) {
        process.stderr.write(
          `gaia audit: could not remove temp folder ${folder}\n`
        );
      }
    }
  } finally {
    releaseSignals();
  }
};

/** Why the change is not exempt, or undefined when all of it is proven. */
const whyNotExempt = (tree: Tree): string | undefined => {
  const {base, effects, head, root} = tree;

  // The protected and instruction paths are read at HEAD as well as at `base`.
  if (headCommit(tree) !== head) {
    throw new Error(`${head} is not the commit checked out in ${root}`);
  }

  if (git(tree, 'merge-base', '--is-ancestor', base, head).exitCode !== 0) {
    throw new Error(`${base} is not an ancestor of ${head}`);
  }

  const files = changedFiles(tree);

  if (files.length === 0) return 'nothing changed';

  return whyUnread({before: base, effects, head, root}, files, {
    isClassNameCode: false,
    withLists: (check) =>
      withTemporaryFolder(effects, (folder) => {
        const machinery = materializeMachinery(effects, {
          auditFolder: folder,
          base,
          root,
        });

        if (!machinery.ok) throw new Error(machinery.message);

        return check({
          auditFolder: folder,
          base,
          effects,
          machineryRoot: machinery.machineryRoot,
          root,
        });
      }),
  });
};

/** Prints the answer and returns its exit code. */
export const runExempt = (
  effects: Effects,
  options: Options,
  write: (text: string) => void = (text) => {
    process.stdout.write(text);
  }
): number => {
  try {
    const why = whyNotExempt({...options, effects});

    write(
      why === undefined ? `exempt ${options.head}\n` : `not exempt: ${why}\n`
    );

    return why === undefined ? EXEMPT_EXIT.exempt : EXEMPT_EXIT.unproven;
  } catch (error: unknown) {
    structuredError({
      code: 'exempt_failed',
      message: error instanceof Error ? error.message : String(error),
    });

    return EXEMPT_EXIT.refused;
  }
};
