/** The YAML comment stripper; `comment-strip.ts` states the strippers' contract. */
import {codeWeight, gapsToCode, placementOf} from './comment-strip.js';
import type {Stripped} from './comment-strip.js';

type LineScan = {code: string; comment?: string};

/** One YAML line: its code and its comment; undefined on an unclosed quote. */
const scanYamlLine = (line: string): LineScan | undefined => {
  let quote: string | undefined;

  for (let cursor = 0; cursor < line.length; cursor += 1) {
    const character = line.charAt(cursor);

    if (quote === '"' && character === '\\') {
      // A double-quoted scalar's `\"` does not close it.
      cursor += 1;
    } else if (quote !== undefined) {
      if (character === quote) quote = undefined;
    } else if (character === "'" || character === '"') {
      quote = character;
    } else if (
      character === '#' &&
      (cursor === 0 || /\s/.test(line[cursor - 1] ?? ''))
    ) {
      return {code: line.slice(0, cursor), comment: line.slice(cursor)};
    }
  }

  return quote === undefined ? {code: line} : undefined;
};

// A block scalar's header: after a key, a list dash or alone, with any anchor
// or tag before it and the indentation and chomping indicators in either order.
const BLOCK_SCALAR_START = /(?:^|:\s|-\s)\s*(?:[!&]\S*\s+)*[>|][\d+-]*\s*$/;

/** A line inside a block scalar: blank, or indented past the scalar's key. */
const isBlockBody = (
  line: string,
  indent: number,
  blockIndent: number | undefined
): boolean =>
  blockIndent !== undefined && (line.trim() === '' || indent > blockIndent);

const keepYamlLine = (
  scan: LineScan,
  {
    anchors,
    comments,
    kept,
    placements,
  }: {
    anchors: number[];
    comments: string[];
    kept: string[];
    placements: string[];
  }
): void => {
  if (scan.comment !== undefined) {
    comments.push(scan.comment);
    anchors.push(codeWeight(kept.join('')) + codeWeight(scan.code));
    placements.push(placementOf(scan.code, ''));
  }

  const code = scan.code.trimEnd();

  if (code !== '' || scan.comment === undefined) kept.push(code);
};

/**
 * YAML: a `#` that starts a word outside quotes is a comment; a block
 * scalar's body (after `|` or `>`) is data, so it is kept whole. Indentation
 * and inner spacing carry meaning, so only a line's trailing space and a line
 * holding nothing but a comment are dropped.
 */
export const stripYaml = (text: string): Stripped | undefined => {
  const anchors: number[] = [];
  const comments: string[] = [];
  const kept: string[] = [];
  const placements: string[] = [];
  const codeLines: boolean[] = [];
  const commentLines: number[] = [];
  let blockIndent: number | undefined;

  for (const line of text.split('\n')) {
    const indent = line.length - line.trimStart().length;

    if (isBlockBody(line, indent, blockIndent)) {
      kept.push(line);
      codeLines.push(line.trim() !== '');
    } else {
      const scan = scanYamlLine(line);

      if (scan === undefined) return undefined;
      blockIndent = BLOCK_SCALAR_START.test(scan.code) ? indent : undefined;
      keepYamlLine(scan, {anchors, comments, kept, placements});
      if (scan.comment !== undefined) commentLines.push(codeLines.length);
      codeLines.push(scan.code.trim() !== '');
    }
  }

  return {
    anchors,
    code: kept.join('\n'),
    comments,
    gaps: gapsToCode(codeLines, commentLines),
    placements,
  };
};
