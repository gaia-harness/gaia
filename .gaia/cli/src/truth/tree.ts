/** Read access to one checked-out tree, with each file read and each search run once. */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {gitZArgs, splitZStream} from '../util/git-z.js';

export type Tree = {
  files: () => string[];
  /** A file's lines, or nothing when the tree does not hold it. */
  lines: (file: string) => readonly string[] | undefined;
  root: string;
  /** The lines a pattern matches, or nothing when the search cannot run. */
  search: (search: Search) => string[] | undefined;
};

type Search = {paths: readonly string[]; pattern: string};

const SEARCH_TIMEOUT_SECONDS = 30;

// `git grep` reports "no match" with exit 1 and anything wrong above it.
const NO_MATCH_EXIT = 1;

export const openTree = (effects: Effects, root: string): Tree => {
  let listed: string[] | undefined;
  const held = new Map<string, readonly string[] | undefined>();
  const searched = new Map<string, string[] | undefined>();

  const list = (paths: readonly string[]) =>
    effects.run('git', ['-C', root, ...gitZArgs('ls-files', ['--', ...paths])]);

  const lines = (file: string): readonly string[] | undefined => {
    if (!held.has(file)) {
      const text =
        // A citation is a model's text: only a path inside the tree is read.
        path.isAbsolute(file) || path.normalize(file).startsWith('..') ?
          undefined
        : effects.readFile(path.join(root, file));
      const split = text?.split('\n');

      held.set(file, split?.at(-1) === '' ? split.slice(0, -1) : split);
    }

    return held.get(file);
  };

  const runSearch = ({paths, pattern}: Search): string[] | undefined => {
    // Over a path that holds nothing, finding nothing proves nothing.
    // A path git refuses fails the listing, and lists nothing too.
    if (paths.some((scope) => list([scope]).stdout === '')) return undefined;

    const result = effects.run(
      'git',
      [
        '-C',
        root,
        '-c',
        'core.quotepath=false',
        'grep',
        '--no-color',
        // The user's git settings can add these to every line.
        '--no-line-number',
        '--no-column',
        '-I',
        '-P',
        '-e',
        pattern,
        '--',
        ...paths,
      ],
      {timeoutSeconds: SEARCH_TIMEOUT_SECONDS}
    );

    return result.exitCode > NO_MATCH_EXIT ?
        undefined
      : result.stdout.split('\n').filter((line) => line !== '');
  };

  return {
    files: () => {
      if (listed !== undefined) return listed;

      const {exitCode, stderr, stdout} = list([]);

      // An empty list would read as a tree with nothing to judge.
      if (exitCode !== 0) {
        throw new Error(`cannot list ${root}: ${stderr.trim()}`);
      }

      listed = splitZStream(stdout);

      return listed;
    },
    lines,
    root,
    search: (search) => {
      const key = JSON.stringify([search.pattern, search.paths]);

      if (!searched.has(key)) searched.set(key, runSearch(search));

      return searched.get(key);
    },
  };
};
