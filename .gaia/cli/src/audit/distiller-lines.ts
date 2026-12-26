/**
 * The distiller input's line layer: long lines cut into pieces a Read page
 * shows whole, and each issue's section, with context-only text quoted.
 */
import type {PullRequestContext} from './distiller-input.js';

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

export const toLinePieces = (entry: string): string[] =>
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

export const issueSection = ({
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
