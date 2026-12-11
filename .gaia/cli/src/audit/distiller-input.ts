/**
 * The one file the requirement distiller reads: captures, closing issues and
 * the PR description, capped to fit its window. A read check closes each
 * section and recurs after every READ_CHECK_INTERVAL characters or
 * READ_CHECK_LINES lines, and an end marker closes the file: a distiller that
 * skips a Read page of the input misses a check it must echo. The checks are
 * plain lines, so a search can collect them without the text between: they
 * catch a skipped middle, never force a read.
 */
import {createHash} from 'node:crypto';
import type {CaptureKind} from './state.js';

export type CaptureRow = {kind: CaptureKind; text: string; ts: string};

/** The rendered input and what a distiller that read all of it echoes. */
export type DistillerInput = {
  /** The input's last line. */
  marker: string;
  /** Every read check, in input order. */
  readChecks: string[];
  text: string;
};

export type PullRequestContext = {
  description: string;
  issues: {body: string; number: number; title: string}[];
};

// Past about this many tokens of input the oldest captures are dropped, so a
// long-running branch still fits the distiller's window with room to reason.
const INPUT_TOKEN_CAP = 150_000;
const CHARACTERS_PER_TOKEN = 4;

// A check follows the line that brings a run to this many characters or lines.
// A Read page ends at about 25,000 tokens or 2,000 lines, whichever comes
// first. A run between checks ends under the character limit plus one line
// piece, and a piece is at most 2,000 UTF-16 units, so a run stays under
// 6,000 units: within a page even at 3 tokens a unit.
const READ_CHECK_INTERVAL = 4000;
const READ_CHECK_LINES = 1000;

// A longer line is split into pieces of at most this many code points, which is
// at most 2,000 UTF-16 units (an astral code point is two), so dense text never
// spans a page with no check inside it, and a Read tool that cuts off lines at
// 2,000 characters still shows each piece whole.
const LINE_PIECE_CODE_POINTS = 1000;
const LINE_PIECE = new RegExp(
  String.raw`[\s\S]{1,${LINE_PIECE_CODE_POINTS}}`,
  'gu'
);

const splitLongLine = (line: string): string[] =>
  line === '' ?
    [line]
  : Array.from(line.matchAll(LINE_PIECE), (match) => match[0]);

// One read check line and the blank line after it: `READ-CHECK-<n>-` and 12
// hex digits, the index counted at four digits.
const READ_CHECK_CHARACTERS = 30;

// What renderDistillerInput adds around a row's text: the `## n. kind at ts`
// header and the four newlines around the row. The index is counted at
// seven digits, far past any real row count.
const ROW_FRAMING_CHARACTERS = 20;

/**
 * Drops the oldest rows until the whole input fits under the cap. Each row is
 * charged the read checks its own length can add; `fixedCharacters`, the
 * input rendered with no rows, carries the section checks and the end marker.
 */
export const capRows = (
  rows: readonly CaptureRow[],
  fixedCharacters: number
): {dropped: number; kept: CaptureRow[]} => {
  const budget = INPUT_TOKEN_CAP * CHARACTERS_PER_TOKEN - fixedCharacters;
  const kept: CaptureRow[] = [];
  let used = 0;

  for (const row of rows.toReversed()) {
    // Splitting a long line adds one newline, and one line, per piece after the
    // first; the row's length over the piece size bounds that from above.
    const splits = Math.floor(row.text.length / LINE_PIECE_CODE_POINTS);
    const characters =
      row.text.length +
      row.kind.length +
      row.ts.length +
      ROW_FRAMING_CHARACTERS +
      splits;
    // The text's own lines, the header and the two blank lines around it.
    const lines = row.text.split('\n').length + 3 + splits;
    const checks = Math.ceil(
      characters / READ_CHECK_INTERVAL + lines / READ_CHECK_LINES
    );

    used += characters + checks * READ_CHECK_CHARACTERS;
    if (used > budget) break;
    kept.unshift(row);
  }

  return {dropped: rows.length - kept.length, kept};
};

/** The input's top-level sections, each a list of lines, sources labelled. */
const renderSections = (
  rows: readonly CaptureRow[],
  context: PullRequestContext,
  droppedRows: number
): string[][] => {
  const captures: string[] = ['# Captures, oldest first', ''];

  if (droppedRows > 0) {
    captures.push(
      `(${droppedRows} oldest capture rows were left out to fit the input cap.)`,
      ''
    );
  }

  rows.forEach((row, index) => {
    captures.push(
      `## ${index + 1}. ${row.kind} at ${row.ts}`,
      '',
      row.text,
      ''
    );
  });

  if (rows.length === 0) captures.push('(no captures)', '');

  return [
    captures,
    ...context.issues.map((issue) => [
      `# issue #${issue.number}: ${issue.title}`,
      '',
      issue.body,
      '',
    ]),
    ['# PR description', '', context.description || '(empty)', ''],
  ];
};

const digest = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

/**
 * The one input file the distiller reads. Each read check is a digest of the
 * input and its index, so it cannot be guessed, and the end marker a digest of
 * everything above its `# End of input` heading; the same input always gives the same file.
 */
export const renderDistillerInput = (
  rows: readonly CaptureRow[],
  context: PullRequestContext,
  droppedRows: number
): DistillerInput => {
  const sections = renderSections(rows, context, droppedRows);
  const seed = digest(sections.flat().join('\n'));
  const readChecks: string[] = [];
  const lines: string[] = [];

  const addCheck = (): void => {
    const index = readChecks.length + 1;
    const check = digest(`${seed}:${index}`).slice(0, 12);
    const value = `READ-CHECK-${index}-${check}`;

    readChecks.push(value);
    lines.push(value, '');
  };

  for (const section of sections) {
    let charactersSinceCheck = 0;
    let linesSinceCheck = 0;
    const sectionLines = section.flatMap((entry) =>
      entry.split('\n').flatMap((line) => splitLongLine(line))
    );

    for (const line of sectionLines) {
      lines.push(line);
      charactersSinceCheck += line.length + 1;
      linesSinceCheck += 1;

      if (
        charactersSinceCheck >= READ_CHECK_INTERVAL ||
        linesSinceCheck >= READ_CHECK_LINES
      ) {
        addCheck();
        charactersSinceCheck = 0;
        linesSinceCheck = 0;
      }
    }
    if (linesSinceCheck > 0) addCheck();
  }

  const body = lines.join('\n');
  const marker = `END-${digest(body).slice(0, 16)}`;

  return {
    marker,
    readChecks,
    text: `${body}\n# End of input\n\n${marker}\n`,
  };
};
