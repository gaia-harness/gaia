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
    // NUL-separated, for the reason `listUntrackedPaths` gives.
    ['status', '--porcelain', '-z', `--untracked-files=${untracked}`],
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

const UNTRACKED_PREFIX = '?? ';

// The branch, HEAD, tree and status entries of one snapshot.
const entriesOf = (snapshot: string): string[] =>
  snapshot.split(/[\n\0]/).filter((entry) => entry !== '');

const trackedOf = (entries: readonly string[]): string =>
  entries.filter((entry) => !entry.startsWith(UNTRACKED_PREFIX)).join('\0');

/**
 * Moves the untracked files a reading call left into its call folder, since a
 * person may have made one meanwhile. One that was there before the call stays.
 * False when anything else changed too, or a file stays: the tree is then not
 * the one the call started on.
 */
export const setAsideStrayFiles = (
  {auditFolder, effects, root}: ModelContext,
  {before, step}: {before: string; step: string}
): boolean => {
  const now = entriesOf(snapshotTree(effects, root));
  const earlier = entriesOf(before);

  if (trackedOf(now) !== trackedOf(earlier)) return false;

  const known = new Set(earlier);
  const files = now
    .filter((entry) => entry.startsWith(UNTRACKED_PREFIX) && !known.has(entry))
    .map((entry) => entry.slice(UNTRACKED_PREFIX.length));
  const folder = path.join(auditFolder, 'calls', `${step}.stray`);

  for (const file of files) {
    const target = path.join(folder, file);

    effects.mkdir(path.dirname(target));
    effects.run('mv', [path.join(root, file), target]);
  }

  appendEvent(effects, auditFolder, {files, folder, kind: 'stray-files', step});

  return snapshotTree(effects, root) === before;
};
