/** Which lines of the pull request's diff GitHub takes a review comment on. */
import type {FlowContext} from './state.js';
import {git} from './step-helpers.js';

// As GitHub draws the diff: three lines of context, and hunks one line apart
// joined. One line outside it makes GitHub refuse a whole review, so no setting
// of the person's git may change these.
const PULL_REQUEST_DIFF = [
  '-c',
  'core.quotePath=false',
  'diff',
  '--unified=3',
  '--inter-hunk-context=1',
  '--diff-algorithm=myers',
  '--indent-heuristic',
  '--find-renames',
  '-l1000',
  '--no-relative',
  '--submodule=short',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--src-prefix=a/',
  '--dst-prefix=b/',
] as const;

/** Each changed file's hunks, in the numbers of the diff's new side. */
export type DiffLines = ReadonlyMap<string, readonly LineRange[]>;

type LineRange = {first: number; last: number};

const hunkRanges = (section: string): LineRange[] =>
  [...section.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)].map(
    ([, first, count = '1']) => ({
      first: Number(first),
      last: Number(first) + Number(count) - 1,
    })
  );

// The new side's path; undefined for a deleted file, and for a name git quotes.
const newPath = (section: string): string | undefined =>
  // Git ends the header of a name holding a space with a tab.
  /^\+\+\+ b\/(.*?)\t?$/m.exec(section.split(/^@@ /m, 1)[0] ?? '')?.[1];

/**
 * The pull request's diff at `head`, undefined when git cannot say. The whole
 * tree is read, since a diff of one file cannot see that it was renamed, and
 * would give each of its lines as added.
 */
export const pullRequestLines = (
  context: Pick<FlowContext, 'base' | 'effects' | 'root'>,
  head: string
): DiffLines | undefined => {
  const diff = git(context, ...PULL_REQUEST_DIFF, `${context.base}...${head}`);

  if (diff.exitCode !== 0) return undefined;

  // Each line of a hunk's body starts with a mark of its own, so none reads as
  // the start of a file or of a hunk.
  return new Map(
    diff.stdout.split(/^diff --git /m).flatMap((section) => {
      const file = newPath(section);

      return file === undefined ? [] : [[file, hunkRanges(section)] as const];
    })
  );
};

export const isInDiff = (
  lines: DiffLines,
  file: string,
  line: number
): boolean =>
  lines.get(file)?.some(({first, last}) => line >= first && line <= last) ===
  true;
