/**
 * Comment strippers for the prose-only proof: each splits a file into its
 * code and its comments, or refuses (undefined) when it cannot scan the text,
 * so an unclosed quote or heredoc never reads as a comment-only change.
 */
/**
 * A file's code with its comments taken out, and the comments. The code is
 * canonical: two texts differing only in comments and in whitespace that
 * carries no meaning in the language give the same string. `anchors[i]` places
 * `comments[i]` in that code: the count of non-whitespace code characters
 * before it, so a comment moved past code gets a new anchor and one moved only
 * across whitespace keeps it.
 */
export type Stripped = {anchors: number[]; code: string; comments: string[]};

const codeWeight = (code: string): number => code.replaceAll(/\s/g, '').length;

// The last code character after which a `/` starts a regular expression, not
// a division; an empty string is the start of the file.
const REGEX_PRECEDER = /^$|[(,=:[!&|?{};+\-*%<>~^]$/;
const REGEX_KEYWORD =
  /(?:^|[^\w$])(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/;

type ScriptState = {
  anchors: number[];
  braces: number;
  code: string;
  comments: string[];
  index: number;
  /** String, template and regular expression text, kept exactly as written. */
  literals: string[];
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

// Stands in the code for a literal, so collapsing whitespace never reaches one.
const LITERAL_MARK = '\u0001';

/** Takes the text from the cursor up to `end` as a literal. */
const keepLiteral = (state: ScriptState, end: number): true => {
  state.literals.push(state.text.slice(state.index, end));
  state.code += LITERAL_MARK;
  state.index = end;

  return true;
};

const readQuoted = (state: ScriptState, quote: string): boolean => {
  let cursor = state.index + 1;

  while (cursor < state.text.length) {
    const character = state.text[cursor];

    if (character === '\\') cursor += 2;
    else if (character === quote) return keepLiteral(state, cursor + 1);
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
      return keepLiteral(state, cursor + 1);
    } else if (character === '$' && state.text[cursor + 1] === '{') {
      state.templates.push(state.braces);
      state.braces += 1;
      keepLiteral(state, cursor);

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

  return keepLiteral(state, cursor);
};

const readComment = (state: ScriptState, isBlock: boolean): boolean => {
  const {anchors, code, comments, index, text} = state;
  const close =
    isBlock ? text.indexOf('*/', index + 2) : text.indexOf('\n', index);

  if (isBlock && close === -1) return false;

  const end =
    isBlock ? close + 2
    : close === -1 ? text.length
    : close;

  const comment = text.slice(index, end);

  comments.push(comment);
  anchors.push(codeWeight(code));
  // A block comment separates tokens, and one spanning lines is also the line
  // break automatic semicolon insertion reads; a line comment ends at its
  // newline.
  if (isBlock) state.code += comment.includes('\n') ? '\n' : ' ';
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

// Collapses whitespace between tokens and drops blank lines; a line break is
// kept, since automatic semicolon insertion reads it.
const collapseLines = (code: string): string =>
  code
    .split('\n')
    .map((line) => line.replaceAll(/\s+/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n');

/** JavaScript and TypeScript: strings, templates and regexes kept, comments taken out. */
export const stripScript = (text: string): Stripped | undefined => {
  const state: ScriptState = {
    anchors: [],
    braces: 0,
    code: '',
    comments: [],
    index: 0,
    literals: [],
    templates: [],
    text,
  };

  while (state.index < text.length) {
    if (!readScriptToken(state)) return undefined;
  }

  return state.templates.length === 0 ?
      {
        anchors: state.anchors,
        code: [collapseLines(state.code), ...state.literals].join('\u0000'),
        comments: state.comments,
      }
    : undefined;
};

type LineScan = {code: string; comment?: string; quote?: string};

const startsWord = (
  line: string,
  cursor: number,
  isWordOpen: boolean
): boolean =>
  cursor === 0 ? !isWordOpen : /[ \t;|&()]/.test(line[cursor - 1] ?? '');

/**
 * One shell line: its code, its comment, and the quote still open at its end.
 * Whitespace outside quotes collapses to one space and is dropped at either
 * end; inside quotes, and escaped, it is kept. A line continuing a backslash
 * keeps its leading space, which separates words.
 */
const scanShellLine = (
  line: string,
  openQuote: string | undefined,
  {isContinuation, isWordOpen}: {isContinuation: boolean; isWordOpen: boolean}
): LineScan => {
  let quote = openQuote;
  let code = '';
  let cursor = 0;
  let isSpacePending = false;

  const append = (token: string): void => {
    if (isSpacePending && (code !== '' || isContinuation)) code += ' ';
    isSpacePending = false;
    code += token;
  };

  while (cursor < line.length) {
    const character = line[cursor] ?? '';
    const isEscape = character === '\\' && quote !== "'";

    if (isEscape) {
      append(line.slice(cursor, cursor + 2));
      cursor += 2;
    } else if (
      quote === undefined &&
      character === '#' &&
      startsWord(line, cursor, isWordOpen)
    ) {
      return {code, comment: line.slice(cursor)};
    } else if (quote === undefined && /[ \t]/.test(character)) {
      // Bash splits words on these alone: a carriage return or a no-break
      // space is part of its word.
      isSpacePending = true;
      cursor += 1;
    } else {
      if (quote === undefined && (character === "'" || character === '"')) {
        quote = character;
      } else if (character === quote) {
        quote = undefined;
      }

      append(character);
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

type ShellState = {
  anchors: number[];
  comments: string[];
  heredoc?: string;
  isContinuation: boolean;
  /** The continued line ends inside a word, which the next line extends. */
  isWordOpen: boolean;
  kept: string[];
  quote?: string;
};

/**
 * Whether a continuing line's code leaves a word open: bash drops the
 * backslash-newline, so a `#` opening the next line then joins that word.
 */
const leavesWordOpen = (code: string, wasOpen: boolean): boolean => {
  const before = code.slice(0, -1);

  return before === '' ? wasOpen : (
      !/(?:^|[^\\])(?:\\\\)*[ \t;|&()]$/.test(before)
    );
};

/** Reads one shell line outside a heredoc body into the state. */
const readShellLine = (state: ShellState, line: string): void => {
  const wasQuoted = state.quote !== undefined;
  const wasContinued = state.isContinuation;
  const scan = scanShellLine(line, state.quote, state);

  state.quote = scan.quote;

  if (scan.comment !== undefined) {
    state.comments.push(scan.comment);
    state.anchors.push(codeWeight(state.kept.join('')) + codeWeight(scan.code));
  }
  state.heredoc = heredocOpened(scan);
  state.isContinuation = /(?:^|[^\\])(?:\\\\)*\\$/.test(scan.code);
  state.isWordOpen =
    state.isContinuation && leavesWordOpen(scan.code, state.isWordOpen);
  // A blank line inside a quoted string is part of the string, and a blank or
  // comment line after a continuation ends the command there.
  if (scan.code !== '' || wasQuoted || wasContinued) state.kept.push(scan.code);
};

/**
 * Shell: quotes and heredoc bodies kept as code, a `#` that starts a word
 * taken out as a comment. The shebang is code.
 */
export const stripShell = (text: string): Stripped | undefined => {
  const lines = text.split('\n');
  const bodyStart = text.startsWith('#!') ? 1 : 0;
  const state: ShellState = {
    anchors: [],
    comments: [],
    isContinuation: false,
    isWordOpen: false,
    kept: lines.slice(0, bodyStart),
  };

  for (const line of lines.slice(bodyStart)) {
    if (state.heredoc === undefined) {
      readShellLine(state, line);
    } else {
      state.kept.push(line);
      if (line.replace(/^\t+/, '') === state.heredoc) state.heredoc = undefined;
    }
  }

  return state.heredoc === undefined && state.quote === undefined ?
      {
        anchors: state.anchors,
        code: state.kept.join('\n'),
        comments: state.comments,
      }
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

const keepYamlLine = (
  scan: LineScan,
  {
    anchors,
    comments,
    kept,
  }: {anchors: number[]; comments: string[]; kept: string[]}
): void => {
  if (scan.comment !== undefined) {
    comments.push(scan.comment);
    anchors.push(codeWeight(kept.join('')) + codeWeight(scan.code));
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
  let blockIndent: number | undefined;

  for (const line of text.split('\n')) {
    const indent = line.length - line.trimStart().length;

    if (isBlockBody(line, indent, blockIndent)) {
      kept.push(line);
    } else {
      const scan = scanYamlLine(line);

      if (scan === undefined) return undefined;
      blockIndent = BLOCK_SCALAR_START.test(scan.code) ? indent : undefined;
      keepYamlLine(scan, {anchors, comments, kept});
    }
  }

  return {anchors, code: kept.join('\n'), comments};
};
