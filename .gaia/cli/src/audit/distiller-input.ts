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

export type CaptureRow = {
  kind: CaptureKind;
  text: string;
  ts: string;
  /**
   * The words the user wrote, where `text` also holds words they did not: an
   * answer row's answer and notes, each whole, without the question Claude
   * asked or the labels around them.
   */
  userTexts?: readonly string[];
};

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
  issues: {
    body: string;
    /** A context-only issue past the reserve: no section, only counted in the left-out note. */
    isLeftOut?: boolean;
    /** False when the author cannot write to the repository: context only. */
    isRequirementSource: boolean;
    number: number;
    title: string;
  }[];
};

// Past about this many tokens of input the oldest captures are dropped, so a
// long-running branch still fits the distiller's window with room to reason.
const INPUT_TOKEN_CAP = 150_000;
const CHARACTERS_PER_TOKEN = 4;

// Context-only issue text gets its own share of the cap, held on every run, so
// untrusted text can never push a trusted capture out of the input. Holding it
// only when a context-only issue is attached would make the kept captures
// depend on whether one is. All context-only bodies share it, in order.
const CONTEXT_ONLY_RESERVE_CHARACTERS = 10_000 * CHARACTERS_PER_TOKEN;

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
// 2,000 characters still shows each piece whole. A piece ends after whitespace
// where it can, so a name or path the distiller must copy is not cut in two.
const LINE_PIECE_CODE_POINTS = 1000;

const linePiecePattern = (codePoints: number): RegExp =>
  new RegExp(
    [
      String.raw`[\s\S]{1,${codePoints}}$`,
      String.raw`[\s\S]{0,${codePoints - 1}}\s`,
      String.raw`[\s\S]{1,${codePoints}}`,
    ].join('|'),
    'gu'
  );

const LINE_PIECE = linePiecePattern(LINE_PIECE_CODE_POINTS);

const splitLongLine = (line: string, pattern = LINE_PIECE): string[] =>
  line === '' ?
    [line]
  : Array.from(line.matchAll(pattern), (match) => match[0]);

const toLinePieces = (entry: string): string[] =>
  entry.split('\n').flatMap((line) => splitLongLine(line));

// Every line of a context-only issue starts with this, so none of its text can
// open a section of its own. Its pieces are cut short by the prefix's length,
// so the prefixed piece is never split again.
const CONTEXT_ONLY_PREFIX = '> ';
const CONTEXT_ONLY_PIECE = linePiecePattern(
  LINE_PIECE_CODE_POINTS - CONTEXT_ONLY_PREFIX.length
);

/**
 * The fewest code points between two places one line is cut where its source
 * has no whitespace: such a cut follows only a whole piece with none.
 */
export const MINIMUM_CUT_PIECE_CODE_POINTS =
  LINE_PIECE_CODE_POINTS - CONTEXT_ONLY_PREFIX.length;

// Every line break a reader may honour, not only `\n`.
const LINE_BREAK_PATTERN = /\r\n?|[\v\f\u0085\u2028\u2029]/g;

const quotedPieces = (text: string): string[] =>
  text
    .replaceAll(LINE_BREAK_PATTERN, '\n')
    .split('\n')
    .flatMap((line) => splitLongLine(line, CONTEXT_ONLY_PIECE))
    .map((piece) => `${CONTEXT_ONLY_PREFIX}${piece}`);

const issueSection = ({
  body,
  isLeftOut = false,
  isRequirementSource,
  number,
  title,
}: PullRequestContext['issues'][number]): string[] =>
  isRequirementSource ? [`# issue #${number}: ${title}`, '', body, '']
  : isLeftOut ? []
  : [
      // `\s` misses U+0085, so the breaks are normalized first.
      `# context-only issue #${number}: ${title.replaceAll(LINE_BREAK_PATTERN, '\n').replaceAll(/\s+/g, ' ')}`,
      '',
      ...quotedPieces(body),
      '',
    ];

// One read check line and the blank line after it: `READ-CHECK-<n>-` and 12
// hex digits, the index counted at four digits.
const READ_CHECK_CHARACTERS = 30;

// What renderDistillerInput adds around a row's text: the `## n. kind at ts`
// header, its newline and the two blank lines around the text. The index is
// counted at seven digits, far past any real row count.
const ROW_FRAMING_CHARACTERS = 19;

const CAPTURES_HEADING = '# Captures, oldest first';

const droppedNote = (count: number): string =>
  `(${count} oldest capture rows were left out to fit the input cap.)`;

// The note at its longest, its newline and the blank line after it.
const DROPPED_NOTE_CHARACTERS = droppedNote(9_999_999).length + 2;

// The kept rows' checks push the later sections' check numbers up, by at most
// two digits each. One per READ_CHECK_INTERVAL of fixed text covers the long
// sections, and this allowance the checks that close up to 50 short ones.
const SECTION_RENUMBERING_CHARACTERS = 100;

/**
 * Drops the oldest rows until the whole input fits under the cap, less the
 * context-only reserve. `fixedCharacters`, the input rendered with no rows and
 * no context-only issue, carries the sections' own checks and the end marker. The rows are charged the checks their running
 * length adds to the captures section, as the renderer counts a run across rows.
 */
export const capRows = (
  rows: readonly CaptureRow[],
  fixedCharacters: number
): {dropped: number; kept: CaptureRow[]} => {
  const budget =
    INPUT_TOKEN_CAP * CHARACTERS_PER_TOKEN -
    CONTEXT_ONLY_RESERVE_CHARACTERS -
    fixedCharacters -
    DROPPED_NOTE_CHARACTERS -
    SECTION_RENUMBERING_CHARACTERS -
    2 * Math.ceil(fixedCharacters / READ_CHECK_INTERVAL);
  const kept: CaptureRow[] = [];
  let used = 0;
  // The captures section's heading and dropped-rows note, with their blank
  // lines, count toward its first check.
  let sectionCharacters = CAPTURES_HEADING.length + 2 + DROPPED_NOTE_CHARACTERS;
  let sectionLines = 4;

  for (const row of rows.toReversed()) {
    const pieces = toLinePieces(row.text);
    let characters = row.kind.length + row.ts.length + ROW_FRAMING_CHARACTERS;

    for (const piece of pieces) characters += piece.length + 1;

    used += characters;
    sectionCharacters += characters;
    // The text's pieces, the header and the two blank lines around it.
    sectionLines += pieces.length + 3;

    // Each check before the section's last ends a run of at least one limit.
    const checks =
      Math.floor(sectionCharacters / READ_CHECK_INTERVAL) +
      Math.floor(sectionLines / READ_CHECK_LINES);

    if (used + checks * READ_CHECK_CHARACTERS > budget) break;
    kept.unshift(row);
  }

  return {dropped: rows.length - kept.length, kept};
};

/** Splits a text into grapheme clusters, the units a reader sees as one character. */
export const GRAPHEMES = new Intl.Segmenter();

const truncatedNote = (count: number): string =>
  `(${count} UTF-16 code units of this issue were left out to fit the input cap.)`;

const leftOutNote = (count: number): string =>
  `(${count} context-only issues were left out to fit the input cap.)`;

// The left-out note at its longest, its blank line and its read check.
const LEFT_OUT_NOTE_CHARACTERS =
  leftOutNote(9_999_999).length + 2 + READ_CHECK_CHARACTERS;

// An upper bound on what a section adds to the input: its line pieces, and a
// check for each run of a limit plus the one that closes it.
const sectionCharacters = (
  issue: PullRequestContext['issues'][number]
): number => {
  const lines = issueSection(issue).flatMap((entry) => toLinePieces(entry));
  const characters = lines.reduce((sum, line) => sum + line.length + 1, 0);
  const checks =
    Math.floor(characters / READ_CHECK_INTERVAL) +
    Math.floor(lines.length / READ_CHECK_LINES) +
    1;

  return characters + checks * READ_CHECK_CHARACTERS;
};

/**
 * The context with its context-only issue bodies cut, in order, to share the
 * context-only reserve; a cut body ends with a note of how much was left out.
 * An issue whose section does not fit even with only the cut note for a body
 * is left out, and one note, held back from the reserve, counts every such
 * issue, so the reserve bounds the context-only text however many issues there
 * are. Writer issues are untouched.
 */
const fitContextOnly = <Context extends PullRequestContext>(
  context: Context
): Context => {
  let remaining = CONTEXT_ONLY_RESERVE_CHARACTERS - LEFT_OUT_NOTE_CHARACTERS;

  const issues = context.issues.map((issue) => {
    if (issue.isRequirementSource) return issue;

    const cost = sectionCharacters(issue);

    if (cost <= remaining) {
      remaining -= cost;

      return issue;
    }

    // Not even the heading and the cut note fit, so the body is never segmented.
    if (
      sectionCharacters({
        ...issue,
        body: `\n${truncatedNote(issue.body.length)}`,
      }) > remaining
    ) {
      return {...issue, isLeftOut: true};
    }

    // Cut between graphemes, so no character is split in two.
    const graphemes = Array.from(
      GRAPHEMES.segment(issue.body),
      ({segment}) => segment
    );
    const cutAt = (length: number): PullRequestContext['issues'][number] => ({
      ...issue,
      body: `${graphemes.slice(0, length).join('')}\n${truncatedNote(graphemes.slice(length).join('').length)}`,
    });

    // The longest prefix that fits, by binary search: a longer prefix never
    // costs less.
    let low = 0;
    let high = graphemes.length - 1;

    while (low < high) {
      const middle = Math.ceil((low + high) / 2);

      if (sectionCharacters(cutAt(middle)) <= remaining) low = middle;
      else high = middle - 1;
    }

    const cut = cutAt(low);

    remaining -= sectionCharacters(cut);

    return cut;
  });

  return {...context, issues};
};

/** The input's top-level sections, each a list of lines, sources labelled. */
const renderSections = (
  rows: readonly CaptureRow[],
  context: PullRequestContext,
  droppedRows: number
): string[][] => {
  const captures: string[] = [CAPTURES_HEADING, ''];

  if (droppedRows > 0) captures.push(droppedNote(droppedRows), '');

  rows.forEach((row, index) => {
    captures.push(
      `## ${index + 1}. ${row.kind} at ${row.ts}`,
      '',
      row.text,
      ''
    );
  });

  if (rows.length === 0) captures.push('(no captures)', '');

  const leftOut = context.issues.filter(({isLeftOut}) => isLeftOut).length;

  return [
    captures,
    ...context.issues.map(issueSection),
    ...(leftOut > 0 ? [[leftOutNote(leftOut), '']] : []),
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
    const sectionLines = section.flatMap((entry) => toLinePieces(entry));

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

/**
 * The input's parts under the cap: the context with its context-only bodies
 * cut to the reserve, and the newest capture rows that fit beside the rest.
 * The rows are charged only for the trusted text, so no context-only text
 * changes which rows are kept.
 */
export const fitDistillerInput = <Context extends PullRequestContext>(
  rows: readonly CaptureRow[],
  context: Context
): {context: Context; dropped: number; kept: CaptureRow[]} => {
  const trusted = {
    ...context,
    issues: context.issues.filter((issue) => issue.isRequirementSource),
  };
  const fixed = renderDistillerInput([], trusted, 0).text.length;

  return {context: fitContextOnly(context), ...capRows(rows, fixed)};
};
