/**
 * Applies confirmed fixes to a worktree: exact replacements, made by a script
 * and not by a model. A row it cannot place safely is left for a person or a
 * session to fix by hand, and always reported.
 */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {lineOf} from '../fitness/markdown.js';
import {escapeRegExp} from '../util/escape-regexp.js';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {readableRange} from './batches.js';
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

const countIn = (text: string, part: string): number =>
  text.split(part).length - 1;

// `git grep` reports "no match" with exit 1 and anything wrong above it.
const NO_MATCH_EXIT = 1;

const holdersOf = (
  {effects, root}: Worktree,
  text: string,
  paths: readonly string[]
): string[] => {
  const {exitCode, stderr, stdout} = effects.run('git', [
    '-C',
    root,
    ...gitZArgs('grep', ['-l', '-F', '-e', text, '--', ...paths]),
  ]);

  // An empty list here would read as "no test asserts it and there are no copies".
  if (exitCode > NO_MATCH_EXIT) {
    throw new Error(`cannot search ${root}: ${stderr.trim()}`);
  }

  return splitZStream(stdout);
};

/** The line each occurrence of `part` starts on. */
const linesOf = (text: string, part: string): number[] =>
  [...text.matchAll(new RegExp(escapeRegExp(part), 'g'))].map(({index}) =>
    lineOf(text, index)
  );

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
  const found = linesOf(text, row.old);

  if (found.length === 0) return 'the old text is not in the file';

  if (found.length > 1) {
    return `the old text is in the file ${found.length} times, at lines ${found.join(', ')}`;
  }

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

type Copies = {
  /** Files that hold all the old text, so the confirmed false stands there too. */
  toFix: Copy[];
  /** Files that hold only a line of it, or old text too short to mean one thing. */
  toRead: Copy[];
};

type Copy = {file: string; text: string};

/** The lines `part` starts on, as `file:line`. */
const placesOf = ({file, text}: Copy, part: string): string[] =>
  linesOf(text, part).map((line) => `${file}:${line}`);

/** What to look for in other files: of several lines, the longest the fix changes. */
const soughtIn = ({new: next, old}: FixRow): string => {
  if (!old.includes('\n')) return old;

  const kept = new Set(next.split('\n').map((line) => line.trim()));

  return longestLine(
    old
      .split('\n')
      .filter((line) => !kept.has(line.trim()))
      .join('\n')
  );
};

// A heading's `#` goes too, which is harmless: both sides are read this way.
const COMMENT_MARK = /^\s*(?:(?:\/\/|#|\*)(?=\s|$))?/;

/** The text's words, comment marks left out, each with the line it is on. */
const wordsOf = (text: string): {line: number; word: string}[] =>
  text.split('\n').flatMap((held, index) =>
    held
      .replace(COMMENT_MARK, '')
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => ({line: index + 1, word}))
  );

/** Empties each occurrence of `part`, keeping every line where it was. */
const blanked = (text: string, part: string): string =>
  text.split(part).join(part.replaceAll(/[^\n]/g, ''));

/** The lines `part` starts on when line breaks and comment marks are ignored. */
const wrappedLinesOf = (text: string, part: string): number[] => {
  const sought = wordsOf(part)
    .map(({word}) => word)
    .join(' ');

  if (sought === '') return [];

  let joined = '';
  const starts = wordsOf(text).map(({line, word}) => {
    const at = joined.length;

    joined += `${word} `;

    return {at, line};
  });

  return [...joined.matchAll(new RegExp(escapeRegExp(sought), 'g'))].map(
    // Every match starts at or after the first word, so the fallback is unused.
    ({index}) => starts.findLast(({at}) => at <= index)?.line ?? 1
  );
};

/** The file's text where it states the present: released changelog lines are emptied. */
const presentText = ({effects, root}: Worktree, file: string): string => {
  const text = effects.readFile(path.join(root, file)) ?? '';
  const [first, last] = readableRange({path: file, text});

  return text
    .split('\n')
    .map((line, index) => (index + 1 >= first && index + 1 <= last ? line : ''))
    .join('\n');
};

/**
 * Places that state the text with other line breaks, which an exact search
 * cannot see. The file the row edits is among them.
 */
const wrappedPlaces = (worktree: Worktree, row: FixRow): string[] => {
  const sought = soughtIn(row);
  // A line break never splits a word, so every such file holds the longest one.
  const longestWord = wordsOf(sought)
    .map(({word}) => word)
    .reduce((best, word) => (word.length > best.length ? word : best), '');

  if (longestWord === '') return [];

  return holdersOf(worktree, longestWord, [])
    .filter((file) => stratumOf(file) !== undefined)
    .flatMap((file) => {
      const text = presentText(worktree, file);
      const fixedAway =
        row.new.includes(sought) ? blanked(text, row.new) : text;

      return wrappedLinesOf(
        blanked(blanked(fixedAway, row.old), sought),
        sought
      ).map((line) => `${file}:${line}`);
    });
};

/** The other files that may hold a confirmed false. A rewording has none. */
const copiesOf = (worktree: Worktree, row: FixRow): Copies => {
  if (row.action === undefined) return {toFix: [], toRead: []};

  const changed = soughtIn(row);
  const copies = holdersOf(worktree, changed || longestLine(row.old), [])
    .filter((file) => file !== row.path && stratumOf(file) !== undefined)
    .map((file) => ({file, text: presentText(worktree, file)}))
    .filter((copy) => !isApplied(copy.text, row));
  const isWhole = ({text}: Copy): boolean =>
    row.old.length >= SHORTEST_COPY && text.includes(row.old);

  return {
    toFix: copies.filter((copy) => isWhole(copy)),
    toRead: changed === '' ? [] : copies.filter((copy) => !isWhole(copy)),
  };
};

/** Whether the script may edit copies of this text at all. */
const isCopiedByScript = ({action, old}: FixRow): boolean =>
  action !== 'delete' && !old.includes('\n');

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

/** The note's parts for copies the script did not edit, each by path and line. */
const copyNotes = (
  row: FixRow,
  left: readonly (Copy & {skipped?: string})[],
  {toRead, wrapped}: {toRead: readonly Copy[]; wrapped: readonly string[]}
): string[] => {
  const toFix = left.flatMap(({skipped, ...copy}) =>
    placesOf(copy, row.old).map((place) =>
      skipped === undefined ? place : `${place} (${skipped})`
    )
  );
  // One line can hold both an exact match and the start of a wrapped one.
  const places = [
    ...new Set([
      ...toRead.flatMap((copy) => placesOf(copy, soughtIn(row))),
      ...wrapped,
    ]),
  ];

  return [
    ...(toFix.length === 0 ?
      []
    : [`copies to fix by hand: ${toFix.join(', ')}`]),
    ...(places.length === 0 ? [] : [`places to check: ${places.join(', ')}`]),
  ];
};

const applyFix = (worktree: Worktree, row: FixRow): FixResult => {
  const {effects, root} = worktree;
  const file = path.join(root, row.path);
  const text = effects.readFile(file) ?? '';
  const result = {copies: [], id: row.id, path: row.path};
  const isDone = isApplied(text, row);
  const {toFix, toRead} = copiesOf(worktree, row);
  const wrapped = row.action === undefined ? [] : wrappedPlaces(worktree, row);
  // The changelog's text is masked to its unreleased section, so it is never written.
  const found = toFix.map((copy) => ({
    ...copy,
    skipped:
      isCopiedByScript(row) && copy.file !== 'CHANGELOG.md' ?
        copyProblem(copy, row)
      : 'not edited by the script',
  }));
  const copies = found.filter((copy) => copy.skipped === undefined);
  const repeated = copies.find((copy) => countIn(copy.text, row.old) > 1);
  const problem =
    (isDone ? undefined : problemWith(worktree, row, text)) ??
    (repeated &&
      `${repeated.file} holds the old text ${countIn(repeated.text, row.old)} times`);

  // Nothing is edited, so every copy is still to fix.
  if (problem !== undefined) {
    return {
      ...result,
      note: [problem, ...copyNotes(row, found, {toRead, wrapped})].join('; '),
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
  const notes = copyNotes(
    row,
    found.filter((copy) => copy.skipped !== undefined),
    {toRead, wrapped}
  );

  if (notes.length > 0) {
    return {...done, note: notes.join('; '), status: 'by-hand'};
  }

  return {...done, status: targets.length === 0 ? 'already' : 'applied'};
};

/** One result per row, in order; a later row sees what an earlier one changed. */
export const applyFixes = (
  effects: Effects,
  root: string,
  rows: readonly FixRow[]
): FixResult[] => rows.map((row) => applyFix({effects, root}, row));
