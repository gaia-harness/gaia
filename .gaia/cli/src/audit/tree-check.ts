/** Whether a call that may only read left the tree as it was, and the files it left when not. */
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {checkoutKeptPark} from './audit-stop.js';
import type {Effects} from './effects.js';
import type {ModelContext} from './model.js';
import {appendEvent} from './state.js';
import {mktempDirectory, showAt} from './step-helpers.js';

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

/** The untracked files, only those `pathspecs` match when it names any; undefined when git cannot list them. */
export const listUntrackedPaths = (
  {effects, root}: Pick<ModelContext, 'effects' | 'root'>,
  pathspecs: readonly string[] = []
): string[] | undefined => {
  // NUL-separated: git quotes a non-ASCII path in its line output, and a quoted
  // path matches nothing it is compared with.
  const listed = effects.run('git', [
    '-C',
    root,
    ...gitZArgs('ls-files', [
      '--others',
      '--exclude-standard',
      ...(pathspecs.length > 0 ? ['--', ...pathspecs] : []),
    ]),
  ]);

  return listed.exitCode === 0 ? splitZStream(listed.stdout) : undefined;
};

const UNTRACKED_PREFIX = '?? ';

// The branch, HEAD, tree and status entries of one snapshot.
const entriesOf = (snapshot: string): string[] =>
  snapshot.split(/[\n\0]/).filter((entry) => entry !== '');

const trackedOf = (entries: readonly string[]): string =>
  entries.filter((entry) => !entry.startsWith(UNTRACKED_PREFIX)).join('\0');

const SET_ASIDE = 'set-aside';

type Checkout = Pick<ModelContext, 'auditFolder' | 'effects' | 'root'>;

// A new folder in the run's audit folder, no other call's: `name` ends in `XXXXXX`.
const makeFolder = ({auditFolder, effects}: Checkout, name: string): string => {
  const template = path.join(auditFolder, name);

  effects.run('mkdir', ['-p', path.dirname(template)]);

  const folder = mktempDirectory(effects, template);

  if (folder === undefined) {
    throw checkoutKeptPark(
      'no folder could be made for the untracked files in the checkout'
    );
  }

  return folder;
};

// The files HEAD's own ignore rules cover, however a `.gitignore` was edited
// since, or undefined when git cannot say. Its `.gitignore` files are read from
// a scratch folder, so the checkout and its index stay as they are.
const ignoredAtHead = (
  context: Checkout,
  files: readonly string[]
): string[] | undefined => {
  const {effects, root} = context;
  const listed = effects.run('git', [
    '-C',
    root,
    ...gitZArgs('ls-tree', ['-r', '--full-tree', '--name-only', 'HEAD']),
  ]);

  if (listed.exitCode !== 0) return undefined;

  const folder = makeFolder(context, 'head-rules.XXXXXX');

  try {
    // Not `git restore`: it takes the index lock another git may hold, and runs
    // the repository's `post-checkout` hook.
    for (const file of splitZStream(listed.stdout).filter(
      (tracked) => path.basename(tracked) === '.gitignore'
    )) {
      const rules = showAt(context, 'HEAD', file);

      if (rules === undefined) return undefined;

      effects.mkdir(path.dirname(path.join(folder, file)));
      effects.writeFile(path.join(folder, file), rules);
    }

    const checked = effects.run(
      'git',
      [
        '-C',
        root,
        `--work-tree=${folder}`,
        ...gitZArgs('check-ignore', ['--stdin']),
      ],
      {input: files.map((file) => `${file}\0`).join('')}
    );

    // Exit 1: it ignores none.
    return checked.exitCode <= 1 ? splitZStream(checked.stdout) : undefined;
  } finally {
    effects.run('rm', ['-rf', '--', folder]);
  }
};

/**
 * The files HEAD does not track whose content on disk differs from `tree`'s.
 * A person may have saved one since the tree was written, so a restore from it
 * would overwrite their edit with no copy.
 */
export const untrackedEdits = (
  {effects, root}: Pick<ModelContext, 'effects' | 'root'>,
  tree: string,
  files: readonly string[]
): string[] => {
  const run = (...args: string[]) => effects.run('git', ['-C', root, ...args]);

  return files.filter(
    (file) =>
      run('cat-file', '-e', `HEAD:${file}`).exitCode !== 0 &&
      effects.run('ls', ['-d', path.join(root, file)]).exitCode === 0 &&
      run('hash-object', '--', file).stdout !==
        run('rev-parse', `${tree}:${file}`).stdout
  );
};

/**
 * The one way an untracked file leaves the checkout: it moves to a folder of
 * its own under `set-aside` in the run's audit folder and is never deleted,
 * since a person may have made it. A file HEAD ignores and a nested repository,
 * which git lists as a folder, stay where they are. One that cannot be moved
 * parks the run, named only with `isFileNamed`: the reason is published.
 */
export const moveFilesAside = (
  context: Checkout,
  {
    files: listed,
    isFileNamed,
    step,
  }: {files: readonly string[]; isFileNamed: boolean; step: string}
): void => {
  const {auditFolder, effects, root} = context;
  const candidates = listed.filter((file) => !file.endsWith('/'));

  if (candidates.length === 0) return;

  const ignored = ignoredAtHead(context, candidates);

  if (ignored === undefined) {
    throw checkoutKeptPark('git could not read the ignore rules of HEAD');
  }

  const kept = new Set(ignored);
  const files = candidates.filter((file) => !kept.has(file));

  if (files.length === 0) return;

  const folder = makeFolder(context, path.join(SET_ASIDE, 'XXXXXX'));
  const moved: string[] = [];
  const left: string[] = [];

  for (const file of files) {
    const source = path.join(root, file);
    const target = path.join(folder, file);
    const isMoved =
      effects.run('mkdir', ['-p', path.dirname(target)]).exitCode === 0 &&
      effects.run('mv', [source, target]).exitCode === 0;

    if (isMoved) moved.push(file);
    // One that is gone by now, such as an editor's swap file, needs no move.
    else if (effects.run('ls', ['-d', source]).exitCode === 0) left.push(file);
  }

  appendEvent(effects, auditFolder, {
    files: moved,
    folder,
    kind: 'stray-files',
    left,
    step,
  });

  if (left.length > 0) {
    throw checkoutKeptPark(
      `${isFileNamed ? left[0] : 'an untracked file (recorded locally)'} could not be moved out of the checkout`
    );
  }
};

/** What to tell a person when the run moved files aside; undefined when it moved none. */
export const setAsideNote = ({
  auditFolder,
  effects,
}: Pick<ModelContext, 'auditFolder' | 'effects'>): string | undefined => {
  const folder = path.join(auditFolder, SET_ASIDE);
  const held = effects.run('find', [folder, '!', '-type', 'd']);

  return held.stdout.trim() === '' ?
      undefined
    : `Untracked files that were in the checkout during the audit were moved to \`${SET_ASIDE}\` in the run's audit folder, where \`events.jsonl\` lists them. Copy out what you need: the cleanup after the merge deletes that folder.`;
};

/**
 * Moves the untracked files a reading call left out of the tree. One that was
 * there before the call stays. False when anything else changed too: the tree is
 * then not the one the call started on.
 */
export const setAsideStrayFiles = (
  context: ModelContext,
  {before, step}: {before: string; step: string}
): boolean => {
  const {effects, root} = context;
  const now = entriesOf(snapshotTree(effects, root));
  const earlier = entriesOf(before);

  if (trackedOf(now) !== trackedOf(earlier)) return false;

  const known = new Set(earlier);
  const files = now
    .filter((entry) => entry.startsWith(UNTRACKED_PREFIX) && !known.has(entry))
    .map((entry) => entry.slice(UNTRACKED_PREFIX.length));

  moveFilesAside(context, {
    files,
    isFileNamed: context.mayNameFiles?.() === true,
    step,
  });

  return snapshotTree(effects, root) === before;
};
