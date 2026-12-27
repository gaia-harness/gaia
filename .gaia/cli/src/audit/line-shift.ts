/** Where a line a finding cites sits at another commit, from the file's hunks between the two. */
import type {FlowContext} from './state.js';
import {git} from './step-helpers.js';

/** The `git diff` options that give a file's own text, whatever its git attributes say to show instead, with no context lines. */
export const OWN_TEXT_DIFF = [
  '--unified=0',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--text',
] as const;

type Hunk = {added: number; removed: number; start: number};

/** The hunks of `file` from one commit to another; undefined when git cannot say. */
export const hunksBetween = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  {file, from, to}: {file: string; from: string; to: string}
): Hunk[] | undefined => {
  const diff = git(
    context,
    'diff',
    ...OWN_TEXT_DIFF,
    from,
    to,
    '--',
    `:(literal)${file}`
  );

  if (diff.exitCode !== 0) return undefined;

  return [
    ...diff.stdout.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm),
  ].map((hunk) => ({
    added: hunk[3] === undefined ? 1 : Number(hunk[3]),
    removed: hunk[2] === undefined ? 1 : Number(hunk[2]),
    start: Number(hunk[1]),
  }));
};

/** Where a line of the old side sits on the new side of `hunks`. */
export const shiftedLine = (line: number, hunks: readonly Hunk[]): number =>
  hunks.reduce((shifted, {added, removed, start}) => {
    // An insertion (nothing removed) follows `start`.
    const lastTouched = removed === 0 ? start : start + removed - 1;

    return line > lastTouched ? shifted + added - removed : shifted;
  }, line);

/** Whether one of `hunks` removed or rewrote a line of the old side. */
export const isLineRemoved = (line: number, hunks: readonly Hunk[]): boolean =>
  hunks.some(({removed, start}) => line >= start && line < start + removed);

/**
 * The line cited at commit `raisedAt` as the commit `to` counts it; undefined
 * when it is gone there or git cannot say.
 */
export const lineAt = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  {
    file,
    line,
    raisedAt: from,
  }: {file?: string; line?: number; raisedAt?: string},
  to: string | undefined
): number | undefined => {
  if (from === to) return line;

  if (
    file === undefined ||
    from === undefined ||
    line === undefined ||
    to === undefined
  ) {
    return undefined;
  }

  const hunks = hunksBetween(context, {file, from, to});

  return hunks === undefined || isLineRemoved(line, hunks) ?
      undefined
    : shiftedLine(line, hunks);
};
