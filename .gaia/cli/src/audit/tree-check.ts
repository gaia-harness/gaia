/** Whether a call that may only read left the tree as it was, and the files it left when not. */
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import type {Effects} from './effects.js';
import type {ModelContext} from './model.js';
import {appendEvent} from './state.js';

/**
 * Branch, HEAD, tree and porcelain: a read-only call must leave all four.
 * `untracked: 'no'` leaves out untracked files, for a call allowed to run
 * tests that write their own output.
 */
export const snapshotTree = (
  effects: Effects,
  root: string,
  untracked: 'all' | 'no' = 'all'
): string =>
  [
    ['branch', '--show-current'],
    ['rev-parse', 'HEAD'],
    ['rev-parse', 'HEAD^{tree}'],
    ['status', '--porcelain', `--untracked-files=${untracked}`],
  ]
    .map((args) => effects.run('git', ['-C', root, ...args]).stdout)
    .join('\0');

/** The untracked files; undefined when git cannot list them. */
export const listUntrackedPaths = ({
  effects,
  root,
}: Pick<ModelContext, 'effects' | 'root'>): string[] | undefined => {
  // NUL-separated: git quotes a non-ASCII path in its line output, and a quoted
  // path matches nothing it is compared with.
  const listed = effects.run('git', [
    '-C',
    root,
    ...gitZArgs('ls-files', ['--others', '--exclude-standard']),
  ]);

  return listed.exitCode === 0 ? splitZStream(listed.stdout) : undefined;
};

/**
 * Moves the untracked files a reading call left into its call folder, since a
 * person may have made one meanwhile. False when anything else changed too, or a
 * file stays: the tree is then not the one the call started on.
 */
export const setAsideStrayFiles = (
  {auditFolder, effects, root}: ModelContext,
  {before, step}: {before: string; step: string}
): boolean => {
  const now = snapshotTree(effects, root);
  const statusAt = now.lastIndexOf('\0') + 1;
  const trackedStatus = now
    .slice(statusAt)
    .split('\n')
    .filter((line) => !line.startsWith('?? '))
    .join('\n');

  if (now.slice(0, statusAt) + trackedStatus !== before) return false;

  const files = listUntrackedPaths({effects, root});

  if (files === undefined) return false;

  const folder = path.join(auditFolder, 'calls', `${step}.stray`);

  for (const file of files) {
    const target = path.join(folder, file);

    effects.mkdir(path.dirname(target));
    effects.run('mv', [path.join(root, file), target]);
  }

  appendEvent(effects, auditFolder, {files, folder, kind: 'stray-files', step});

  return snapshotTree(effects, root) === before;
};
