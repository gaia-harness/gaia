/**
 * Applies confirmed fixes to a worktree: exact replacements, made by a script
 * and not by a model. A row it cannot place safely is left for a person or a
 * session to fix by hand, and always reported.
 */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {isCommentLine} from './gates.js';
import {stratumOf} from './scope.js';
import type {Claim, FixAction} from './types.js';

export type FixResult = {
  copies: string[];
  id: string;
  note?: string;
  path: string;
  status: 'already' | 'applied' | 'by-hand';
};

export type FixRow = {
  /** Absent on a rewording. */
  action?: FixAction;
  id: string;
  new: string;
  old: string;
  path: string;
  pins: readonly string[];
  surface: Claim['surface'];
};

// Shorter text can stand in two files and mean two things.
const SHORTEST_COPY = 40;
const SHORTEST_PIN = 20;

type Worktree = {effects: Effects; root: string};

const TESTS = ['*.bats', '*.test.ts', '.gaia/tests', '.gaia/scripts/tests'];

const holdersOf = (
  {effects, root}: Worktree,
  text: string,
  paths: readonly string[]
): string[] =>
  splitZStream(
    effects.run('git', [
      '-C',
      root,
      ...gitZArgs('grep', ['-l', '-F', '-e', text, '--', ...paths]),
    ]).stdout
  );

const countIn = (text: string, part: string): number =>
  text.split(part).length - 1;

/** Replaces `old`, taking its line ends along when whole lines go. */
const replaceText = (text: string, old: string, next: string): string => {
  const at = text.indexOf(old);
  const end = at + old.length;
  const isWholeLines =
    (at === 0 || text[at - 1] === '\n') && text[end] === '\n';

  return (
    text.slice(0, at) +
    next +
    text.slice(next === '' && isWholeLines ? end + 1 : end)
  );
};

const longestLine = (text: string): string =>
  text
    .split('\n')
    .map((line) => line.trim())
    .reduce((best, line) => (line.length > best.length ? line : best), '');

const problemWith = (
  worktree: Worktree,
  row: FixRow,
  text: string
): string | undefined => {
  const times = countIn(text, row.old);

  if (times === 0) return 'the old text is not in the file';
  if (times > 1) return `the old text is in the file ${times} times`;

  // Deleting a comment that shares its line with code, or an edit of several
  // lines that are not all comment lines, is done by hand.
  if (
    row.surface === 'comment' &&
    !row.old.split('\n').every((line) => line === '' || isCommentLine(line)) &&
    (row.action === 'delete' || row.old.includes('\n'))
  ) {
    return 'the old text holds more than comment lines';
  }

  const line = longestLine(row.old);
  const asserted =
    line.length >= SHORTEST_PIN ? holdersOf(worktree, line, TESTS) : [];
  const pins = [...new Set([...row.pins, ...asserted])];

  return pins.length > 0 ?
      `a test may assert the old text: ${pins.join(', ')}`
    : undefined;
};

/** Whether the fix stands already; its new text may hold the old one. */
const isApplied = (text: string, {new: next, old}: FixRow): boolean => {
  if (next === '' || !text.includes(next)) return false;

  return (
    !text.includes(old) ||
    (next.includes(old) && !text.split(next).some((rest) => rest.includes(old)))
  );
};

const copiesOf = (worktree: Worktree, row: FixRow): string[] => {
  const isCopied =
    row.action !== undefined &&
    row.action !== 'delete' &&
    !row.old.includes('\n') &&
    row.old.length >= SHORTEST_COPY;

  // Released changelog entries are history, so no copy there is touched.
  return isCopied ?
      holdersOf(worktree, row.old, []).filter(
        (file) =>
          file !== row.path &&
          file !== 'CHANGELOG.md' &&
          stratumOf(file) !== undefined
      )
    : [];
};

const applyFix = (worktree: Worktree, row: FixRow): FixResult => {
  const {effects, root} = worktree;
  const file = path.join(root, row.path);
  const text = effects.readFile(file) ?? '';
  const result = {copies: [], id: row.id, path: row.path};

  if (isApplied(text, row)) return {...result, status: 'already'};

  const copies = copiesOf(worktree, row)
    .map((copy) => ({
      file: copy,
      text: effects.readFile(path.join(root, copy)) ?? '',
    }))
    .filter((copy) => !isApplied(copy.text, row));
  const repeated = copies.find((copy) => countIn(copy.text, row.old) > 1);
  const problem =
    problemWith(worktree, row, text) ??
    (repeated &&
      `${repeated.file} holds the old text ${countIn(repeated.text, row.old)} times`);

  if (problem !== undefined)
    return {...result, note: problem, status: 'by-hand'};

  for (const target of [{file: row.path, text}, ...copies]) {
    effects.writeFile(
      path.join(root, target.file),
      replaceText(target.text, row.old, row.new)
    );
  }

  return {
    ...result,
    copies: copies.map((copy) => copy.file),
    status: 'applied',
  };
};

/** One result per row, in order; a later row sees what an earlier one changed. */
export const applyFixes = (
  effects: Effects,
  root: string,
  rows: readonly FixRow[]
): FixResult[] => rows.map((row) => applyFix({effects, root}, row));
