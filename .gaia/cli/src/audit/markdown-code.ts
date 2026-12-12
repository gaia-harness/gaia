/**
 * Which parts of a Markdown page are code, for the prose proof: a changed one
 * is never prose. Every doubt reads as code, which only widens the audit.
 */

/** A backtick after the opening run makes it inline code, not a fence. */
export const isFenceLine = (trimmed: string): boolean =>
  trimmed.startsWith('~~~') ||
  (trimmed.startsWith('```') && !trimmed.replace(/^`+/, '').includes('`'));

// The lines between a fence's opening and closing lines, to the end of the
// page when it never closes. A fence may sit in a blockquote or a list item.
const fencedLines = (lines: readonly string[]): Set<number> => {
  const fenced = new Set<number>();
  let fence = '';

  for (const [index, line] of lines.entries()) {
    const trimmed = line.replace(/^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)?/, '').trim();
    const run = /^(?:`{3,}|~{3,})/.exec(trimmed)?.[0] ?? '';

    if (fence === '') {
      if (isFenceLine(trimmed)) fence = run;
    } else if (run.startsWith(fence) && run === trimmed) {
      fence = '';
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
