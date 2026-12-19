/**
 * Applies confirmed fixes to a worktree: exact replacements, made by a script
 * and not by a model. A row it cannot place safely is left for a person or a
 * session to fix by hand, and always reported.
 */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {holdsToolText} from './gate-rows.js';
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

  // Short new text can stand elsewhere while the old statement was only reworded.
  if (!text.includes(old)) return next.length >= SHORTEST_COPY;

  return (
    next.includes(old) && !text.split(next).some((rest) => rest.includes(old))
  );
};

type Copy = {file: string; text: string};

/**
 * The other files that hold a confirmed false. A rewording has none. Text of
 * several lines is looked for by its longest, since a copy may wrap or prefix
 * the others differently.
 */
const copiesOf = (worktree: Worktree, row: FixRow): Copy[] => {
  if (row.action === undefined) return [];

  const sought = row.old.includes('\n') ? longestLine(row.old) : row.old;

  // Released changelog entries are history, so no copy there is touched.
  return holdersOf(worktree, sought, [])
    .filter(
      (file) =>
        file !== row.path &&
        file !== 'CHANGELOG.md' &&
        stratumOf(file) !== undefined
    )
    .map((file) => ({
      file,
      text: worktree.effects.readFile(path.join(worktree.root, file)) ?? '',
    }))
    .filter((copy) => !isApplied(copy.text, row));
};

/** Whether the script may edit copies of this text at all. */
const isCopiedByScript = ({action, old}: FixRow): boolean =>
  action !== 'delete' && !old.includes('\n') && old.length >= SHORTEST_COPY;

const surfaceIn = (
  {file, text}: Copy,
  old: string
): FixRow['surface'] | undefined => {
  if (file.endsWith('.md')) return 'doc';

  const line = text.split('\n').find((held) => held.includes(old));

  if (line === undefined) return undefined;

  return isCommentLine(line) ? 'comment' : 'message';
};

/**
 * Why a copy may not take the row's new text: it was confirmed for one kind of
 * text, so another kind gets it from a person.
 */
const copyProblem = (copy: Copy, row: FixRow): string | undefined => {
  const surface = surfaceIn(copy, row.old);

  if (surface !== row.surface) return 'another kind of text';
  if (holdsToolText(surface, row.old)) return 'text a tool parses';

  if (surface === 'message' && row.action !== 'correct') {
    return 'a printed message, which is only corrected';
  }

  return surface === 'comment' && row.action === 'trim' ?
      'a comment whose names were not looked up'
    : undefined;
};

const applyFix = (worktree: Worktree, row: FixRow): FixResult => {
  const {effects, root} = worktree;
  const file = path.join(root, row.path);
  const text = effects.readFile(file) ?? '';
  const result = {copies: [], id: row.id, path: row.path};
  const isDone = isApplied(text, row);
  const found = copiesOf(worktree, row).map((copy) => ({
    ...copy,
    skipped:
      isCopiedByScript(row) ?
        copyProblem(copy, row)
      : 'not edited by the script',
  }));
  const copies = found.filter((copy) => copy.skipped === undefined);
  const byHand = found
    .filter((copy) => copy.skipped !== undefined)
    .map((copy) => `${copy.file} (${copy.skipped})`);
  const leftNote =
    byHand.length === 0 ? [] : [`copies to fix by hand: ${byHand.join(', ')}`];
  const repeated = copies.find((copy) => countIn(copy.text, row.old) > 1);
  const problem =
    (isDone ? undefined : problemWith(worktree, row, text)) ??
    (repeated &&
      `${repeated.file} holds the old text ${countIn(repeated.text, row.old)} times`);

  if (problem !== undefined) {
    return {
      ...result,
      note: [problem, ...leftNote].join('; '),
      status: 'by-hand',
    };
  }

  const targets = [...(isDone ? [] : [{file: row.path, text}]), ...copies];

  for (const target of targets) {
    effects.writeFile(
      path.join(root, target.file),
      replaceText(target.text, row.old, row.new)
    );
  }

  const done = {...result, copies: copies.map((copy) => copy.file)};

  if (leftNote.length > 0) {
    return {...done, note: leftNote[0], status: 'by-hand'};
  }

  return {...done, status: targets.length === 0 ? 'already' : 'applied'};
};

/** One result per row, in order; a later row sees what an earlier one changed. */
export const applyFixes = (
  effects: Effects,
  root: string,
  rows: readonly FixRow[]
): FixResult[] => rows.map((row) => applyFix({effects, root}, row));
