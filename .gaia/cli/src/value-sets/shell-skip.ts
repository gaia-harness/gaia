import type {PendingHeredoc} from './shell-heredoc.js';
import {
  holdsHeredoc,
  readSubstitutionHeredoc,
  skipHeredocBodies,
} from './shell-heredoc.js';

/**
 * Index just past the end of the string that `opener` (`'`, `$'` or a backtick)
 * opened before `from`; end of file when nothing closes it.
 */
export const skipQuoted = (
  source: string,
  from: number,
  opener: string
): number => {
  const closer = opener.at(-1);
  let index = from;

  while (index < source.length) {
    if (source[index] === '\\' && opener !== "'") index += 1;
    else if (source[index] === closer) return index + 1;
    index += 1;
  }

  return source.length;
};

/**
 * Index just past the double-quoted string whose text starts at `from`, the
 * expansions inside it skipped; end of file when nothing closes it. A `$`
 * expansion that runs to end of file is read as text, so a misread one that
 * never closes does not swallow the rest of the file; a misread one that closes
 * later in the file still carries past the closing quote. An unclosed backtick
 * runs to end of file.
 */
const skipDoubleQuoted = (source: string, from: number): number => {
  let index = from;

  while (index < source.length) {
    const character = source[index] as string;

    if (character === '"') return index + 1;

    if (character === '\\') index += 2;
    else if (character === '`') index = skipQuoted(source, index + 1, '`');
    else if (character === '$') {
      // eslint-disable-next-line @typescript-eslint/no-use-before-define -- the skippers recurse into each other
      const end = skipExpansion(source, index, true);

      index = end < source.length ? end : index + 1;
    } else index += 1;
  }

  return source.length;
};

const COMMENT_PRECEDERS = ' \t\n;&|(';
/** A `(` after one of these is part of a word, though some also start one. */
const WORD_PARENTHESIS_PREFIXES = '$<>=@?*+!';

/**
 * What a parenthesis scan carries: the heredocs awaiting their bodies, whether
 * each open `(` is part of a word, and each `)` that leaves its word open.
 */
type ParenthesisScan = {
  openWordFlags: boolean[];
  pending: PendingHeredoc[];
  wordCloses: Set<number>;
};

const newParenthesisScan = (): ParenthesisScan => ({
  openWordFlags: [],
  pending: [],
  wordCloses: new Set(),
});

/**
 * True when the `(` at `openIndex` is part of a word, and so is a `#` after its
 * `)`: it follows a prefix above, or sits inside a word (a regex group) without
 * being the `()` of a function definition.
 */
const isWordParenthesis = (source: string, openIndex: number): boolean => {
  const previous = source[openIndex - 1] ?? '\n';

  return (
    WORD_PARENTHESIS_PREFIXES.includes(previous) ||
    (!COMMENT_PRECEDERS.includes(previous) && source[openIndex + 1] !== ')')
  );
};

/** Records the `(` or `)` at `index`; any other character changes nothing. */
const trackParenthesis = (
  source: string,
  index: number,
  scan: ParenthesisScan
): void => {
  if (source[index] === '(') {
    scan.openWordFlags.push(isWordParenthesis(source, index));
  }

  if (source[index] === ')' && scan.openWordFlags.pop() === true) {
    scan.wordCloses.add(index);
  }
};

/** True when an odd run of backslashes ends just before `index`. */
const isEscaped = (source: string, index: number): boolean => {
  let start = index;

  while (source[start - 1] === '\\') start -= 1;

  return (index - start) % 2 === 1;
};

/** True when the `#` at `index` starts a word, as bash reads a comment. */
const startsComment = (
  source: string,
  index: number,
  wordCloses: ReadonlySet<number>
): boolean => {
  const previous = source[index - 1] ?? '\n';

  // a newline is never taken as escaped: a comment may end in a backslash
  if (previous !== '\n' && isEscaped(source, index - 1)) return false;

  return previous === ')' ?
      !wordCloses.has(index - 1)
    : COMMENT_PRECEDERS.includes(previous);
};

/**
 * Index just past the `((...))` arithmetic opened at `from`, or undefined when
 * the span is not arithmetic. `((` may also open nested subshells: only one
 * closed by `))` is arithmetic. A comment's parentheses would mislead the
 * parenthesis count, and so would a heredoc body's, so a span holding either is
 * left to the command scan.
 */
const readArithmeticEnd = (
  source: string,
  from: number
): number | undefined => {
  // eslint-disable-next-line @typescript-eslint/no-use-before-define -- the skippers recurse into each other
  const {end, hasComment} = scanParentheses(source, from);

  return (
      end < source.length &&
        source.startsWith('))', end - 2) &&
        !hasComment &&
        !holdsHeredoc(source, from, end)
    ) ?
      end
    : undefined;
};

/**
 * Where a command substitution's heredoc newline, comment, `((...))`,
 * here-string or heredoc operator at `index` ends, or undefined when `index`
 * holds none of them.
 */
const skipCommandNoise = (
  source: string,
  index: number,
  {pending, wordCloses}: ParenthesisScan
): number | undefined => {
  const character = source[index];

  if (character === '\n' && pending.length > 0) {
    const bodyEnd = skipHeredocBodies(source, index + 1, pending);

    pending.length = 0;

    return bodyEnd;
  }

  if (character === '#' && startsComment(source, index, wordCloses)) {
    const lineEnd = source.indexOf('\n', index);

    return lineEnd === -1 ? source.length : lineEnd;
  }

  if (source.startsWith('((', index)) {
    const end = readArithmeticEnd(source, index);

    if (end !== undefined && isWordParenthesis(source, index)) {
      wordCloses.add(end - 1);
    }

    return end;
  }

  if (character === '<') {
    if (source.startsWith('<<<', index)) return index + 3;

    const opened = readSubstitutionHeredoc(source, index);

    if (opened === undefined) return undefined;
    pending.push(opened.heredoc);

    return opened.end;
  }

  return undefined;
};

/**
 * Where the escape, quoted string, dollar-quoted string, `$$` or `${...}` at
 * `index` ends, or undefined when `index` holds none of them. A command
 * substitution (`isCommand`) also skips a backtick string; any other scan also
 * skips a nested `$(...)`, which needs its own command scan.
 */
const skipEscapeOrQuote = (
  source: string,
  index: number,
  isCommand: boolean
): number | undefined => {
  const character = source[index] as string;

  if (character === '\\') return index + 2;
  if (character === '"') return skipDoubleQuoted(source, index + 1);

  if (character === "'") return skipQuoted(source, index + 1, "'");

  if (character === '`' && isCommand) {
    const end = skipQuoted(source, index + 1, '`');

    return end < source.length ? end : index + 1;
  }

  const opensExpansion = isCommand ? "$'{" : "$'{(";

  return (
      character === '$' && opensExpansion.includes(source[index + 1] ?? ' ')
    ) ?
      // eslint-disable-next-line @typescript-eslint/no-use-before-define -- the skippers recurse into each other
      skipExpansion(source, index)
    : undefined;
};

/**
 * Walks the parenthesis pair opened at `from`, quotes, escapes and expansions
 * skipped. `end` is just past the pair, or end of file when unbalanced;
 * `hasComment` is true when a `#` the walk did not skip starts a comment.
 */
const scanParentheses = (
  source: string,
  from: number,
  isCommand = false
): {end: number; hasComment: boolean} => {
  let index = from;
  let hasComment = false;
  const scan = newParenthesisScan();

  while (index < source.length) {
    const skipped =
      (isCommand ? skipCommandNoise(source, index, scan) : undefined) ??
      skipEscapeOrQuote(source, index, isCommand);

    if (skipped === undefined) {
      hasComment ||=
        source[index] === '#' && startsComment(source, index, scan.wordCloses);
      trackParenthesis(source, index, scan);
      index += 1;
      if (scan.openWordFlags.length === 0) return {end: index, hasComment};
    } else {
      // a skipped `$(...)` leaves its word open
      if (source.startsWith('$(', index)) scan.wordCloses.add(skipped - 1);
      index = skipped;
    }
  }

  return {end: source.length, hasComment};
};

/**
 * Index just past the parenthesis pair opened at `from`; end of file when
 * unbalanced. A command substitution (`isCommand`) also skips comments and
 * heredoc bodies, whose quotes and parentheses are prose, reads `((...))`
 * arithmetic whole, and never takes a `<<<` here-string for a heredoc.
 */
export const skipParentheses = (
  source: string,
  from: number,
  isCommand = false
): number => scanParentheses(source, from, isCommand).end;

/**
 * Index just past the `}` that closes the `${` whose brace is at `braceIndex`;
 * end of file when none does. A bare `{` is literal, so only a nested
 * expansion nests.
 */
const skipParameterExpansion = (source: string, braceIndex: number): number => {
  let index = braceIndex + 1;

  while (index < source.length) {
    const character = source[index] as string;

    if (character === '}') return index + 1;

    if (character === '\\') index += 2;
    else if (character === '"') index = skipDoubleQuoted(source, index + 1);
    else if (character === "'" || character === '`') {
      index = skipQuoted(source, index + 1, character);
    } else if (character === '$') {
      // eslint-disable-next-line @typescript-eslint/no-use-before-define -- the skippers recurse into each other
      index = skipExpansion(source, index);
    } else index += 1;
  }

  return source.length;
};

/**
 * Index just past the `$(...)`, `${...}`, `$$` or dollar-quoted string that the
 * `$` at `dollarIndex` opens; just past the `$` otherwise. Directly inside a
 * double-quoted string (`isInDoubleQuotes`), `$'` opens no string.
 */
export const skipExpansion = (
  source: string,
  dollarIndex: number,
  isInDoubleQuotes = false
): number => {
  const next = source[dollarIndex + 1];

  if (next === '(') {
    const arithmeticEnd =
      source[dollarIndex + 2] === '(' ?
        readArithmeticEnd(source, dollarIndex + 1)
      : undefined;

    return arithmeticEnd ?? skipParentheses(source, dollarIndex + 1, true);
  }

  if (next === '{') {
    return skipParameterExpansion(source, dollarIndex + 1);
  }

  if (next === '$') return dollarIndex + 2;

  if (next === "'" && !isInDoubleQuotes) {
    return skipQuoted(source, dollarIndex + 2, "$'");
  }

  return dollarIndex + 1;
};
