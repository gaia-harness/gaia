/**
 * Which parts of a Markdown page are code, for the prose proof: a changed one
 * is never prose. Every doubt reads as code, which only widens the audit.
 */

/** A backtick after the opening run makes it inline code, not a fence. */
export const isFenceLine = (trimmed: string): boolean =>
  trimmed.startsWith('~~~') ||
  (trimmed.startsWith('```') && !trimmed.replace(/^`+/, '').includes('`'));

// One blockquote or list item marker ahead of a line's content.
const CONTAINER = /^ {0,3}(?:>[ \t]?|(?:[-*+]|\d{1,9}[.)])[ \t]{1,4})/;

// A fence line may sit this many columns past its container, or past the
// opening line it closes; further in, it is not a fence line.
const FENCE_INDENT = 3;

type FenceLine = {
  /** Where the content starts: the container markers and the indentation. */
  column: number;
  indent: number;
  isListed: boolean;
  quoteDepth: number;
  trimmed: string;
};

/** `line` with its blockquote and list item markers read off. */
export const readFenceLine = (line: string): FenceLine => {
  const spaced = line.replaceAll('\t', ' '.repeat(4));
  let rest = spaced;
  let isListed = false;
  let quoteDepth = 0;
  let marker = CONTAINER.exec(rest)?.[0];

  while (marker !== undefined) {
    if (marker.trim() === '>') quoteDepth += 1;
    else isListed = true;

    rest = rest.slice(marker.length);
    marker = CONTAINER.exec(rest)?.[0];
  }

  const indent = rest.length - rest.trimStart().length;
  const column = spaced.length - rest.length + indent;

  return {column, indent, isListed, quoteDepth, trimmed: rest.trim()};
};

// Whether the line's container ended before the fence closed, which leaves
// what follows impossible to place.
const leavesContainer = (opener: FenceLine, line: FenceLine): boolean =>
  line.quoteDepth < opener.quoteDepth ||
  (opener.isListed && line.column < opener.column);

const closesFence = (
  opener: FenceLine,
  line: FenceLine,
  run: string
): boolean =>
  run.startsWith(/^(?:`+|~+)/.exec(opener.trimmed)?.[0] ?? '') &&
  run === line.trimmed &&
  !line.isListed &&
  line.quoteDepth === opener.quoteDepth &&
  line.column - opener.column <= FENCE_INDENT;

const isUnplaceable = (
  opener: FenceLine | undefined,
  line: FenceLine,
  run: string
): boolean =>
  opener === undefined ?
    isFenceLine(line.trimmed) && line.indent > FENCE_INDENT
  : run !== '' && leavesContainer(opener, line);

// The lines between a fence's opening and closing lines, to the end of the
// page when it never closes. A fence may sit in a blockquote or a list item.
// A fence line that cannot be placed makes the rest of the page code, since a
// wrong guess would swap code and prose from there on.
const fencedLines = (lines: readonly string[]): Set<number> => {
  const fenced = new Set<number>();
  let opener: FenceLine | undefined;

  for (const [index, line] of lines.entries()) {
    const read = readFenceLine(line);
    const run = /^(?:`{3,}|~{3,})/.exec(read.trimmed)?.[0] ?? '';

    if (isUnplaceable(opener, read, run)) {
      for (let rest = index; rest < lines.length; rest += 1) fenced.add(rest);

      break;
    }

    if (opener === undefined) {
      if (isFenceLine(read.trimmed)) opener = read;
    } else if (closesFence(opener, read, run)) {
      opener = undefined;
    } else {
      fenced.add(index);
    }
  }

  return fenced;
};

// An indented code block, in or out of a blockquote. A list continuation is
// indented the same way and is not told apart.
const INDENTED = /^(?: {0,3}>[ \t]?)*(?: {4}| {0,3}\t)/;

/**
 * The indexes of the lines that are code: inside a fence, indented four or
 * more spaces, or inside an HTML `<pre>` or `<code>` element.
 */
export const codeLines = (lines: readonly string[]): ReadonlySet<number> => {
  const code = fencedLines(lines);
  let depth = 0;

  for (const [index, line] of lines.entries()) {
    if (!code.has(index)) {
      // A tag named in an inline code span opens nothing.
      const tags = [
        ...line
          .replaceAll(/(`+)[^`]*\1/g, '')
          .matchAll(/<(\/?)(?:pre|code)\b/gi),
      ];
      const opens = tags.some((tag) => tag[1] === '');

      if (depth > 0 || opens || (INDENTED.test(line) && line.trim() !== '')) {
        code.add(index);
      }

      for (const tag of tags) {
        depth = tag[1] === '' ? depth + 1 : Math.max(0, depth - 1);
      }
    }
  }

  return code;
};

/**
 * Each inline code span outside the code lines, in order. A span runs from a
 * backtick run to the next run of the same length, within one paragraph.
 */
export const inlineCodeOf = (
  lines: readonly string[],
  code: ReadonlySet<number>
): string[] =>
  lines
    .map((line, index) => (code.has(index) ? '' : line))
    .join('\n')
    .split(/\n\s*\n/)
    .flatMap((paragraph) => [
      ...paragraph.matchAll(/(?<!`)(`+)(?!`)([\s\S]+?)(?<!`)\1(?!`)/g),
    ])
    .map((match) => (match[2] ?? '').replaceAll(/\s+/g, ' '));
