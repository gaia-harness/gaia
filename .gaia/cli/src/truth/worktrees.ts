/** The detached worktrees a run judges and confirms in. */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {git as runGit, succeeded} from '../audit/step-helpers.js';

export const git = (
  effects: Effects,
  root: string,
  args: readonly string[]
): string =>
  succeeded(
    `git ${args.join(' ')}`,
    runGit({effects, root}, ...args)
  ).stdout.trim();

// A stalled connection would otherwise hold the run and its lock for good.
const FETCH_TIMEOUT_SECONDS = 120;

/** The commit the remote's main is at now. */
export const currentMain = (effects: Effects, mainRoot: string): string => {
  const fetch = ['fetch', '--no-tags', '--quiet', 'origin', 'main'];

  succeeded(
    `git ${fetch.join(' ')}`,
    effects.run('git', ['-C', mainRoot, ...fetch], {
      timeoutSeconds: FETCH_TIMEOUT_SECONDS,
    })
  );

  return git(effects, mainRoot, ['rev-parse', 'origin/main']);
};

const hasTree = (effects: Effects, folder: string): boolean =>
  effects.readFile(path.join(folder, '.git')) !== undefined;

/** Checks out `commit` at `folder`, unless an earlier run already did. */
export const addWorktree = (
  effects: Effects,
  {commit, folder, mainRoot}: {commit: string; folder: string; mainRoot: string}
): void => {
  if (hasTree(effects, folder)) return;

  git(effects, mainRoot, [
    'worktree',
    'add',
    '--quiet',
    '--force',
    '--detach',
    folder,
    commit,
  ]);
};

/** Removes a run's worktree; git refuses one that holds a change. */
export const removeWorktree = (
  effects: Effects,
  {folder, mainRoot}: {folder: string; mainRoot: string}
): void => {
  if (hasTree(effects, folder)) {
    git(effects, mainRoot, ['worktree', 'remove', folder]);
  }
};
