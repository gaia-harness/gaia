export type PendingHeredoc = {delimiter: string; isTabStripped: boolean};

/** The characters that end an unquoted word. */
export const WORD_BREAK_CHARACTERS = ' \t\r\n;&|()<>';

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

/** The heredoc delimiter at `from`, quotes and escapes removed, and the index just past it. */
const readHeredocDelimiter = (
  source: string,
  from: number
): {end: number; text: string} => {
  let index = from;
  let text = '';
  let openQuote = '';

  while (
    index < source.length &&
    (openQuote !== '' ||
      !WORD_BREAK_CHARACTERS.includes(source[index] as string))
  ) {
    const character = source[index] as string;

    if (character === '\\') {
      text += source[index + 1] ?? '';
      index += 2;
    } else if (
      character === '$' &&
      openQuote === '' &&
      (source[index + 1] === "'" || source[index + 1] === '"')
    ) {
      index += 1;
    } else {
      if (character !== "'" && character !== '"') text += character;
      else if (openQuote === '') openQuote = character;
      else if (openQuote === character) openQuote = '';
      index += 1;
    }
  }

  return {end: index, text};
};

/**
 * The heredoc a `<<` at `from` opens, or undefined when `from` holds no `<<`
 * followed by a word. A `<<` shift outside `((...))` followed by a word
 * reads as a heredoc opener; it is not told apart.
 */
export const readSubstitutionHeredoc = (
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
 * True when the text from `from` to `end` opens a heredoc: a `<<`, a newline
 * before `end`, and a later line equal to the delimiter. A decimal number is
 * read as a shift operand, never a delimiter; a multi-line shift by a name that
 * later stands alone on a line passes too.
 */
export const holdsHeredoc = (
  source: string,
  from: number,
  end: number
): boolean =>
  [...source.slice(from, end).matchAll(/(?<!<)<<(?!<)/g)].some((match) => {
    const opened = readSubstitutionHeredoc(source, from + match.index);

    if (opened === undefined || /^\d+$/.test(opened.heredoc.delimiter)) {
      return false;
    }

    const newline = source.indexOf('\n', opened.end);
    const {delimiter, isTabStripped} = opened.heredoc;

    return (
      newline !== -1 &&
      newline < end &&
      source
        .slice(newline + 1)
        .split('\n')
        .some(
          (line) =>
            (isTabStripped ? line.replace(/^\t+/, '') : line).replace(
              /\r$/,
              ''
            ) === delimiter
        )
    );
  });
