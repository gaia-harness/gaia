/**
 * Comment strippers for the prose-only proof: each splits a file into its
 * code and its comments, or refuses (undefined) when it cannot scan the text,
 * so an unclosed quote or heredoc never reads as a comment-only change.
 */
/** A file's code with its comments taken out, and the comments. */
export type Stripped = {code: string; comments: string[]};

// The last code character after which a `/` starts a regular expression, not
// a division; an empty string is the start of the file.
const REGEX_PRECEDER = /^$|[(,=:[!&|?{};+\-*%<>~^]$/;
const REGEX_KEYWORD =
  /(?:^|[^\w$])(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/;

type ScriptState = {
  braces: number;
  code: string;
  comments: string[];
  index: number;
  /** The brace depth each open template substitution closes at, innermost last. */
  templates: number[];
  text: string;
};

/** Takes the text from the cursor up to `end` as code. */
const keep = (state: ScriptState, end: number): true => {
  state.code += state.text.slice(state.index, end);
  state.index = end;

  return true;
};

const readQuoted = (state: ScriptState, quote: string): boolean => {
  let cursor = state.index + 1;

  while (cursor < state.text.length) {
    const character = state.text[cursor];

    if (character === '\\') cursor += 2;
    else if (character === quote) return keep(state, cursor + 1);
    else if (character === '\n') return false;
    else cursor += 1;
  }

  return false;
};

/** Reads a template's text from the cursor to its closing backtick or next `${`. */
const readTemplateChunk = (state: ScriptState): boolean => {
  let cursor = state.index;

  while (cursor < state.text.length) {
    const character = state.text[cursor];

    if (character === '\\') {
      cursor += 2;
    } else if (character === '`') {
      return keep(state, cursor + 1);
    } else if (character === '$' && state.text[cursor + 1] === '{') {
      state.templates.push(state.braces);
      state.braces += 1;

      return keep(state, cursor + 2);
    } else {
      cursor += 1;
    }
  }

  return false;
};

const readRegex = (state: ScriptState): boolean => {
  let cursor = state.index + 1;
  let isInClass = false;

  while (cursor < state.text.length) {
    const character = state.text[cursor] ?? '';

    if (character === '\\') cursor += 2;
    else if (character === '\n') return false;
    else if (character === '/' && !isInClass) break;
    else {
      if (character === '[') isInClass = true;
      if (character === ']') isInClass = false;
      cursor += 1;
    }
  }

  if (cursor >= state.text.length) return false;

  cursor += 1;

  while (/[a-z]/i.test(state.text[cursor] ?? '')) cursor += 1;

  return keep(state, cursor);
};

const readComment = (state: ScriptState, isBlock: boolean): boolean => {
  const {comments, index, text} = state;
  const close =
    isBlock ? text.indexOf('*/', index + 2) : text.indexOf('\n', index);

  if (isBlock && close === -1) return false;

  const end =
    isBlock ? close + 2
    : close === -1 ? text.length
    : close;

  comments.push(text.slice(index, end));
  // A block comment separates tokens; a line comment ends at its newline.
  if (isBlock) state.code += ' ';
  state.index = end;

  return true;
};

const closeBrace = (state: ScriptState): boolean => {
  state.braces -= 1;
  keep(state, state.index + 1);

  if (state.templates.at(-1) !== state.braces) return true;

  state.templates.pop();

  return readTemplateChunk(state);
};

const isRegexStart = (state: ScriptState): boolean => {
  const before = state.code.trimEnd();

  return REGEX_PRECEDER.test(before) || REGEX_KEYWORD.test(before);
};

/** Reads one token at the cursor; false when the text cannot be scanned. */
const readScriptToken = (state: ScriptState): boolean => {
  const character = state.text[state.index];
  const next = state.text[state.index + 1];

  if (character === '/' && (next === '/' || next === '*')) {
    return readComment(state, next === '*');
  }

  if (character === "'" || character === '"') {
    return readQuoted(state, character);
  }

  if (character === '`') {
    keep(state, state.index + 1);

    return readTemplateChunk(state);
  }

  if (character === '/' && isRegexStart(state)) return readRegex(state);

  if (character === '}') return closeBrace(state);

  if (character === '{') state.braces += 1;

  return keep(state, state.index + 1);
};

/** JavaScript and TypeScript: strings, templates and regexes kept, comments taken out. */
export const stripScript = (text: string): Stripped | undefined => {
  const state: ScriptState = {
    braces: 0,
    code: '',
    comments: [],
    index: 0,
    templates: [],
    text,
  };

  while (state.index < text.length) {
    if (!readScriptToken(state)) return undefined;
  }

  return state.templates.length === 0 ?
      {code: state.code, comments: state.comments}
    : undefined;
};

type LineScan = {code: string; comment?: string; quote?: string};

/** One shell line: its code, its comment, and the quote still open at its end. */
const scanShellLine = (
  line: string,
  openQuote: string | undefined
): LineScan => {
  let quote = openQuote;
  let code = '';
  let cursor = 0;

  while (cursor < line.length) {
    const character = line[cursor] ?? '';
    const isEscape = character === '\\' && quote !== "'";

    if (isEscape) {
      code += line.slice(cursor, cursor + 2);
      cursor += 2;
    } else if (
      quote === undefined &&
      character === '#' &&
      (cursor === 0 || /[\s;|&()]/.test(line[cursor - 1] ?? ''))
    ) {
      return {code, comment: line.slice(cursor)};
    } else {
      if (quote === undefined && (character === "'" || character === '"')) {
        quote = character;
      } else if (character === quote) {
        quote = undefined;
      }

      code += character;
      cursor += 1;
    }
  }

  return quote === undefined ? {code} : {code, quote};
};

/** The delimiter of a heredoc the line opens; none while a quote is open. */
const heredocOpened = (scan: LineScan): string | undefined =>
  scan.quote === undefined ?
    /<<-?\s*(['"]?)([\w-]+)\1/.exec(scan.code)?.[2]
  : undefined;

/**
 * Shell: quotes and heredoc bodies kept as code, a `#` that starts a word
 * taken out as a comment. The shebang is code.
 */
export const stripShell = (text: string): Stripped | undefined => {
  const comments: string[] = [];
  const lines = text.split('\n');
  const bodyStart = text.startsWith('#!') ? 1 : 0;
  const kept = lines.slice(0, bodyStart);
  let heredoc: string | undefined;
  let quote: string | undefined;

  for (const line of lines.slice(bodyStart)) {
    if (heredoc === undefined) {
      const scan = scanShellLine(line, quote);

      ({quote} = scan);
      if (scan.comment !== undefined) comments.push(scan.comment);
      heredoc = heredocOpened(scan);
      kept.push(scan.code);
    } else {
      kept.push(line);
      if (line.replace(/^\t+/, '') === heredoc) heredoc = undefined;
    }
  }

  return heredoc === undefined && quote === undefined ?
      {code: kept.join('\n'), comments}
    : undefined;
};

/** One YAML line: its code and its comment; undefined on an unclosed quote. */
const scanYamlLine = (line: string): LineScan | undefined => {
  let quote: string | undefined;

  for (let cursor = 0; cursor < line.length; cursor += 1) {
    const character = line.charAt(cursor);

    if (quote === undefined && (character === "'" || character === '"')) {
      quote = character;
    } else if (character === quote) {
      quote = undefined;
    } else if (
      quote === undefined &&
      character === '#' &&
      (cursor === 0 || /\s/.test(line[cursor - 1] ?? ''))
    ) {
      return {code: line.slice(0, cursor), comment: line.slice(cursor)};
    }
  }

  return quote === undefined ? {code: line} : undefined;
};

const BLOCK_SCALAR_START = /(?::|^\s*-)\s*[|>][+-]?\d*\s*$/;

/** A line inside a block scalar: blank, or indented past the scalar's key. */
const isBlockBody = (
  line: string,
  indent: number,
  blockIndent: number | undefined
): boolean =>
  blockIndent !== undefined && (line.trim() === '' || indent > blockIndent);

/**
 * YAML: a `#` that starts a word outside quotes is a comment; a block
 * scalar's body (after `|` or `>`) is data, so it is kept whole.
 */
export const stripYaml = (text: string): Stripped | undefined => {
  const comments: string[] = [];
  const kept: string[] = [];
  let blockIndent: number | undefined;

  for (const line of text.split('\n')) {
    const indent = line.length - line.trimStart().length;

    if (isBlockBody(line, indent, blockIndent)) {
      kept.push(line);
    } else {
      const scan = scanYamlLine(line);

      if (scan === undefined) return undefined;
      if (scan.comment !== undefined) comments.push(scan.comment);
      blockIndent = BLOCK_SCALAR_START.test(scan.code) ? indent : undefined;
      kept.push(scan.code);
    }
  }

  return {code: kept.join('\n'), comments};
};
