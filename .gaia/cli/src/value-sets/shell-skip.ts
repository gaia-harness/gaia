export type PendingHeredoc = {delimiter: string; isTabStripped: boolean};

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
 * expansions inside it skipped; end of file when nothing closes it.
 */
const skipDoubleQuoted = (source: string, from: number): number => {
  let index = from;

  while (index < source.length) {
    const character = source[index] as string;

    if (character === '"') return index + 1;

    if (character === '\\') index += 2;
    else if (character === '`') index = skipQuoted(source, index + 1, '`');
    // eslint-disable-next-line @typescript-eslint/no-use-before-define -- the skippers recurse into each other
    else if (character === '$') index = skipExpansion(source, index, true);
    else index += 1;
  }

  return source.length;
};

/**
 * Consumes heredoc bodies from `from` (the start of the line after a newline);
 * returns the index after the last terminator line, or end of file.
 */
export const skipHeredocBodies = (
  source: string,
  from: number,
  pending: readonly PendingHeredoc[]
): number => {
  let index = from;

  for (const heredoc of pending) {
    let isOpen = true;

    while (isOpen && index < source.length) {
      const lineEnd = source.indexOf('\n', index);
      const stop = lineEnd === -1 ? source.length : lineEnd;
      const raw = source.slice(index, stop).replace(/\r$/, '');
      const candidate = heredoc.isTabStripped ? raw.replace(/^\t+/, '') : raw;

      index = lineEnd === -1 ? source.length : lineEnd + 1;
      isOpen = candidate !== heredoc.delimiter;
    }
  }

  return index;
};

const HEREDOC_DELIMITER_BREAKS = ' \t\r\n;&|()<>';
const COMMENT_PRECEDERS = ' \t\n;&|(';

/** The heredoc delimiter at `from`, quotes and escapes removed, and the index just past it. */
const readHeredocDelimiter = (
  source: string,
  from: number
): {end: number; text: string} => {
  let index = from;
  let text = '';

  while (
    index < source.length &&
    !HEREDOC_DELIMITER_BREAKS.includes(source[index] as string)
  ) {
    const character = source[index] as string;

    if (character === '\\') {
      text += source[index + 1] ?? '';
      index += 2;
    } else if (character === '$' && source[index + 1] === "'") {
      index += 1;
    } else {
      if (character !== "'" && character !== '"') text += character;
      index += 1;
    }
  }

  return {end: index, text};
};

/**
 * The heredoc a `<<` at `from` opens inside a command substitution, or
 * undefined for a lone `<`. A `<<` shift outside `((...))` followed by a word
 * reads as a heredoc opener; it is not told apart.
 */
const readSubstitutionHeredoc = (
  source: string,
  from: number
): undefined | {end: number; heredoc: PendingHeredoc} => {
  if (source[from + 1] !== '<') return undefined;

  const isTabStripped = source[from + 2] === '-';
  let delimiterStart = from + (isTabStripped ? 3 : 2);

  while (source[delimiterStart] === ' ' || source[delimiterStart] === '\t') {
    delimiterStart += 1;
  }

  const delimiter = readHeredocDelimiter(source, delimiterStart);

  return delimiter.text === '' ?
      undefined
    : {end: delimiter.end, heredoc: {delimiter: delimiter.text, isTabStripped}};
};

/**
 * Where a command substitution's heredoc newline, comment, `((...))`,
 * here-string or heredoc operator at `index` ends, or undefined when `index`
 * holds none of them.
 */
const skipCommandNoise = (
  source: string,
  index: number,
  pending: PendingHeredoc[]
): number | undefined => {
  const character = source[index];

  if (character === '\n' && pending.length > 0) {
    const bodyEnd = skipHeredocBodies(source, index + 1, pending);

    pending.length = 0;

    return bodyEnd;
  }

  if (
    character === '#' &&
    COMMENT_PRECEDERS.includes(source[index - 1] ?? '\n')
  ) {
    const lineEnd = source.indexOf('\n', index);

    return lineEnd === -1 ? source.length : lineEnd;
  }

  if (source.startsWith('((', index)) {
    // eslint-disable-next-line @typescript-eslint/no-use-before-define -- the skippers recurse into each other
    return skipParentheses(source, index);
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
 * `index` ends, or undefined when `index` holds none of them.
 */
const skipEscapeOrQuote = (
  source: string,
  index: number
): number | undefined => {
  const character = source[index] as string;

  if (character === '\\') return index + 2;
  if (character === '"') return skipDoubleQuoted(source, index + 1);
  if (character === "'") return skipQuoted(source, index + 1, "'");

  // `$(` is left to the parenthesis count of the caller
  return character === '$' && "$'{".includes(source[index + 1] ?? ' ') ?
      // eslint-disable-next-line @typescript-eslint/no-use-before-define -- the skippers recurse into each other
      skipExpansion(source, index)
    : undefined;
};

/**
 * Index just past the parenthesis pair opened at `from`, quotes, escapes and
 * expansions skipped; end of file when unbalanced. A command substitution
 * (`isCommand`) also skips comments and heredoc bodies, whose quotes and
 * parentheses are prose.
 */
export const skipParentheses = (
  source: string,
  from: number,
  isCommand = false
): number => {
  let depth = 0;
  let index = from;
  const pending: PendingHeredoc[] = [];

  while (index < source.length) {
    const character = source[index];
    const skipped =
      (isCommand ? skipCommandNoise(source, index, pending) : undefined) ??
      skipEscapeOrQuote(source, index);

    if (skipped === undefined) {
      if (character === '(') depth += 1;
      if (character === ')') depth -= 1;
      index += 1;
      if (depth === 0) return index;
    } else index = skipped;
  }

  return source.length;
};

/**
 * The head of a `${...}` whose operator takes a pattern (`#`, `%`, `/`, `^` or
 * `,`), where single quotes quote even inside double quotes.
 */
const PATTERN_OPERATOR_HEAD =
  /^[!#]?(?:[A-Z_]\w*|\d+|[#$*?@!-])(?:\[(?:[^[\]]|\[[^\]]*\])*\])?[#%/,^]/i;

/**
 * Index just past the `}` that closes the `${` whose brace is at `braceIndex`;
 * end of file when none does. A bare `{` is literal, so only a nested
 * expansion nests.
 */
const skipParameterExpansion = (
  source: string,
  braceIndex: number,
  isInDoubleQuotes: boolean
): number => {
  let index = braceIndex + 1;
  const isApostropheLiteral =
    isInDoubleQuotes && !PATTERN_OPERATOR_HEAD.test(source.slice(index));

  while (index < source.length) {
    const character = source[index] as string;

    if (character === '}') return index + 1;

    if (character === '\\') index += 2;
    else if (character === '"') index = skipDoubleQuoted(source, index + 1);
    else if (character === '`' || (character === "'" && !isApostropheLiteral)) {
      index = skipQuoted(source, index + 1, character);
    } else if (character === '$' && source[index + 1] === "'") {
      // bash reads `$'...'` here even inside double quotes
      index = skipQuoted(source, index + 2, "$'");
    } else if (character === '$') {
      // eslint-disable-next-line @typescript-eslint/no-use-before-define -- the skippers recurse into each other
      index = skipExpansion(source, index, isApostropheLiteral);
    } else index += 1;
  }

  return source.length;
};

/**
 * Index just past the `$(...)`, `${...}`, `$$` or dollar-quoted string that the
 * `$` at `dollarIndex` opens; just past the `$` otherwise. `isInDoubleQuotes`
 * says a `'` here is literal, so `$'` opens no string.
 */
export const skipExpansion = (
  source: string,
  dollarIndex: number,
  isInDoubleQuotes = false
): number => {
  const next = source[dollarIndex + 1];

  if (next === '(') {
    return skipParentheses(
      source,
      dollarIndex + 1,
      source[dollarIndex + 2] !== '('
    );
  }

  if (next === '{') {
    return skipParameterExpansion(source, dollarIndex + 1, isInDoubleQuotes);
  }

  if (next === '$') return dollarIndex + 2;

  if (next === "'" && !isInDoubleQuotes) {
    return skipQuoted(source, dollarIndex + 2, "$'");
  }

  return dollarIndex + 1;
};
