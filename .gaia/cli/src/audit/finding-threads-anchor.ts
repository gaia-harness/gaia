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
  '--find-renames',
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

// The new side's path; undefined for a deleted file, and for a name git quotes.
const newPath = (header: string): string | undefined =>
  // Git ends the header of a name holding a space with a tab.
  /^\+\+\+ b\/(.*?)\t?$/.exec(header)?.[1];

// The index after a hunk's body, which its header's two counts measure: a line
// of it can read as a header itself.
const hunkEnd = (
  lines: readonly string[],
  start: number,
  counts: {newSide: number; oldSide: number}
): number => {
  let {newSide, oldSide} = counts;
  let index = start;

  while ((newSide > 0 || oldSide > 0) && index < lines.length) {
    const mark = lines[index]?.charAt(0);

    if (mark === '+' || mark === ' ') newSide -= 1;
    if (mark === '-' || mark === ' ') oldSide -= 1;

    index += 1;
  }

  return index;
};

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

  const files = new Map<string, LineRange[]>();
  const lines = diff.stdout.split('\n');
  let ranges: LineRange[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);

    index += 1;

    if (line.startsWith('+++ ')) {
      const file = newPath(line);

      ranges = [];

      if (file !== undefined) files.set(file, ranges);
    } else if (hunk !== null) {
      const first = Number(hunk[2]);
      const newSide = Number(hunk[3] ?? 1);

      if (newSide > 0) ranges.push({first, last: first + newSide - 1});

      index = hunkEnd(lines, index, {newSide, oldSide: Number(hunk[1] ?? 1)});
    }
  }

  return files;
};

export const isInDiff = (
  lines: DiffLines,
  file: string,
  line: number
): boolean =>
  lines.get(file)?.some(({first, last}) => line >= first && line <= last) ===
  true;
