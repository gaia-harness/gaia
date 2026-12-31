/**
 * The pages `gaia audit exempt` never counts as docs because another file at
 * the merge base brings them in: an import may load one as instructions, and
 * a symlink may give one an agent file's name.
 */
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import type {SignalPathContext} from './signal.js';
import {git, showAt} from './step-helpers.js';

// Everything after an `@` up to a space; a backslash escapes a space in a path.
const IMPORT_PATH = /^(?:\\.|[^\s\\])*/;

/** Every file name `word` may end in: where the import stops is not marked. */
const pageNames = (word: string): string[] =>
  [...word.matchAll(/\.md/gi)].map(({index}) =>
    path.posix
      .basename(word.slice(0, index + 3).replaceAll(/\\(.)/g, '$1'))
      .toLowerCase()
  );

/**
 * Whether any tracked Markdown or instruction file imports a page with
 * `@<path>`. By file name alone, since the path is relative to whichever file
 * imports it, and in any letter case, since a disk may ignore case.
 */
export const importedTest = (
  context: SignalPathContext,
  instruction: readonly string[]
): ((file: string) => boolean) => {
  const found = git(
    context,
    'grep',
    '--no-color',
    '-h',
    '-a',
    '-i',
    '-E',
    '-e',
    String.raw`@.*\.md`,
    context.base,
    '--',
    ':(icase)*.md',
    ...instruction.map((glob) => `:(glob)${glob}`)
  );

  // Exit 1 is "no match".
  if (found.exitCode > 1) throw new Error('cannot read the imports of pages');

  const imported = new Set(
    [...found.stdout.matchAll(/@/g)].flatMap(({index}) =>
      pageNames(IMPORT_PATH.exec(found.stdout.slice(index + 1))?.[0] ?? '')
    )
  );

  return (file) => imported.has(path.posix.basename(file).toLowerCase());
};

const LINK_ENTRY = /^120000 blob [0-9a-f]+\t(.+)$/s;

/** Whether a page is what a tracked symlink points to, or is in a folder one points to. */
export const linkedTest = (
  context: SignalPathContext
): ((file: string) => boolean) => {
  const tree = git(context, ...gitZArgs('ls-tree', ['-r', context.base]));

  if (tree.exitCode !== 0) throw new Error('cannot read the tracked links');

  const targets = splitZStream(tree.stdout).flatMap((entry) => {
    const link = LINK_ENTRY.exec(entry)?.[1];

    if (link === undefined) return [];

    const target = showAt(context, context.base, link);

    if (target === undefined) throw new Error(`cannot read the link ${link}`);

    return [
      path.posix
        .join(path.posix.dirname(link), target)
        .replace(/\/$/, '')
        .toLowerCase(),
    ];
  });

  return (file) => {
    const name = file.toLowerCase();

    // `.` is the repository's top folder, which holds every page.
    return targets.some(
      (target) =>
        target === '.' || name === target || name.startsWith(`${target}/`)
    );
  };
};
