/** The shell comment stripper; `comment-strip.ts` states the strippers' contract. */
import {codeWeight, gapsToCode, placementOf} from './comment-strip.js';
import type {Stripped} from './comment-strip.js';

const BOUNDARY = /[ \t;|&(]/;

// A blank or separator no backslash escapes: an escaped one stays in its word.
// Walks back over the backslashes only, as every unquoted `#` asks this.
const endsOnBoundary = (line: string, cursor: number): boolean => {
  if (!BOUNDARY.test(line.charAt(cursor - 1))) return false;

  let start = cursor - 1;

  while (line[start - 1] === '\\') start -= 1;

  return (cursor - 1 - start) % 2 === 0;
};

const startsWord = (
  line: string,
  cursor: number,
  isWordOpen: boolean
): boolean => (cursor === 0 ? !isWordOpen : endsOnBoundary(line, cursor));

// The open quotes and expansions of a shell text, innermost last: `"`, `'`,
// `$'`, a backtick, `(` for `$(` and its inner parentheses, `{` for `${`.
type ShellStack = string[];

const CLOSERS: Readonly<Record<string, string>> = {
  '"': '"',
  "$'": "'",
  "'": "'",
  '(': ')',
  '`': '`',
  '{': '}',
};

/** Whether commands are read here, so a `#` can open a comment. */
const isCommandText = (open: string | undefined): boolean =>
  open === undefined || open === '(' || open === '`';

/** What the token at the cursor opens inside `open`, if anything. */
const openedBy = (
  open: string | undefined,
  pair: string
): string | undefined => {
  const character = pair.charAt(0);

  if (pair === '$(' || pair === '${') return pair.charAt(1);
  if (character === '`') return character;
  // A double quote holds no further quoting of its own.
  if (open === '"') return undefined;
  if (pair === "$'") return pair;
  if (character === "'" || character === '"') return character;

  return open === '(' && character === '(' ? character : undefined;
};

/** Reads the token at the cursor and moves the stack over it. */
const readShellToken = (
  line: string,
  cursor: number,
  stack: ShellStack
): string => {
  const open = stack.at(-1);
  const character = line.charAt(cursor);
  const pair = line.slice(cursor, cursor + 2);

  if (character === '\\' && open !== "'") return pair;
  // `$$` is the shell's process id, so its second `$` opens nothing.
  if (pair === '$$' && open !== "'") return pair;

  if (open !== undefined && character === CLOSERS[open]) {
    stack.pop();

    return character;
  }

  if (open === "'" || open === "$'") return character;

  const opened = openedBy(open, pair);

  if (opened === undefined) return character;
  stack.push(opened);

  // The two-character openers are one token.
  return pair.startsWith('$') ? pair : character;
};

// A delimiter the scanner can match against a later line: a bare, backslashed
// or wholly quoted word, ended where bash ends a word.
const HEREDOC =
  /^<<(-?)[ \t]*(?:\\?(\w[\w-]*)|'([\w-]+)'|"([\w-]+)")(?=$|[ \t;|&<>()`])/;

type Heredoc = {delimiter: string; isTabStripped: boolean};

type Redirection = {heredoc?: Heredoc; token: string};

/** The `<<` or `<<<` at the cursor; undefined for a delimiter it cannot read. */
const readRedirection = (
  line: string,
  cursor: number
): Redirection | undefined => {
  const rest = line.slice(cursor);

  if (rest.startsWith('<<<')) return {token: '<<<'};

  const match = HEREDOC.exec(rest);

  if (match === null) return undefined;

  const [token, dash, bare, single, double] = match;

  return {
    heredoc: {
      delimiter: bare ?? single ?? double ?? '',
      isTabStripped: dash === '-',
    },
    token,
  };
};

type ShellScan = {code: string; comment?: string; heredoc?: Heredoc};

/** The next token of code or quoted text, and the heredoc it opens. */
const readShellWord = (
  line: string,
  cursor: number,
  stack: ShellStack
): Redirection | undefined =>
  isCommandText(stack.at(-1)) && line.startsWith('<<', cursor) ?
    readRedirection(line, cursor)
  : {token: readShellToken(line, cursor, stack)};

/**
 * Whether the text at the cursor is past what the scanner can follow: a `#`
 * after `)`, which comments after a subshell and joins a word after a
 * substitution; a comment inside backticks, which the closing one ends; or a
 * `case` inside `$(`, whose patterns close no parenthesis.
 */
const isUnreadable = (
  line: string,
  cursor: number,
  stack: ShellStack
): boolean => {
  if (line.charAt(cursor) === '#') {
    return line[cursor - 1] === ')' || stack.includes('`');
  }

  return stack.includes('(') && /^case[ \t]/.test(line.slice(cursor));
};

/**
 * One shell line: its code, its comment, and the heredoc it opens; `stack`
 * carries the quoting across lines. Whitespace between words collapses to one
 * space and is dropped at either end; inside quotes and `${`, and escaped, it
 * is kept. A line continuing a backslash keeps its leading space, which
 * separates words. Undefined when the line cannot be scanned.
 */
const scanShellLine = (
  line: string,
  stack: ShellStack,
  {isContinuation, isWordOpen}: {isContinuation: boolean; isWordOpen: boolean}
): ShellScan | undefined => {
  let code = '';
  let cursor = 0;
  let isSpacePending = false;
  let heredoc: Heredoc | undefined;

  const append = (token: string): void => {
    if (isSpacePending && (code !== '' || isContinuation)) code += ' ';
    isSpacePending = false;
    code += token;
    cursor += token.length;
  };

  while (cursor < line.length) {
    const character = line.charAt(cursor);
    const isCommand = isCommandText(stack.at(-1));
    const isComment =
      isCommand &&
      character === '#' &&
      (line[cursor - 1] === ')' || startsWord(line, cursor, isWordOpen));

    if (
      (isComment || (isCommand && character === 'c')) &&
      isUnreadable(line, cursor, stack)
    ) {
      return undefined;
    }

    if (isComment) {
      return {code, comment: line.slice(cursor), heredoc};
    }

    if (isCommand && /[ \t]/.test(character)) {
      // Bash splits words on these alone: a carriage return or a no-break
      // space is part of its word.
      isSpacePending = true;
      cursor += 1;
    } else {
      const word = readShellWord(line, cursor, stack);

      // A second heredoc on one line has a body this scanner does not queue.
      if (word === undefined || (heredoc && word.heredoc)) return undefined;
      heredoc ??= word.heredoc;
      append(word.token);
    }
  }

  return {code, heredoc};
};

type ShellState = {
  anchors: number[];
  /** Per line so far, whether it holds code. */
  codeLines: boolean[];
  /** The line of each comment. */
  commentLines: number[];
  comments: string[];
  heredoc?: Heredoc;
  isContinuation: boolean;
  /** The continued line ends inside a word, which the next line extends. */
  isWordOpen: boolean;
  kept: string[];
  placements: string[];
  stack: ShellStack;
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

/** Reads one shell line outside a heredoc body into the state; false when it cannot be scanned. */
const readShellLine = (state: ShellState, line: string): boolean => {
  const wasQuoted = state.stack.length > 0;
  const wasContinued = state.isContinuation;
  // The `#` that follows `)` across a backslash-newline is as unreadable as one
  // on the same line.
  const isAfterParenthesis =
    wasContinued && state.kept.at(-1)?.endsWith(')\\') === true;

  if (isAfterParenthesis && line.startsWith('#')) return false;

  const scan = scanShellLine(line, state.stack, state);

  // A heredoc's body would start only after a quote left open on this line.
  if (
    scan === undefined ||
    (scan.heredoc !== undefined && !isCommandText(state.stack.at(-1)))
  ) {
    return false;
  }

  if (scan.comment !== undefined) {
    state.commentLines.push(state.codeLines.length);
    state.comments.push(scan.comment);
    state.anchors.push(codeWeight(state.kept.join('')) + codeWeight(scan.code));
    state.placements.push(placementOf(scan.code, ''));
  }
  state.heredoc = scan.heredoc;
  state.isContinuation = /(?:^|[^\\])(?:\\\\)*\\$/.test(scan.code);
  state.isWordOpen =
    state.isContinuation && leavesWordOpen(scan.code, state.isWordOpen);
  // A blank line inside a quoted string is part of the string, and a blank or
  // comment line after a continuation ends the command there.
  if (scan.code !== '' || wasQuoted || wasContinued) state.kept.push(scan.code);
  state.codeLines.push(scan.code !== '' || wasQuoted);

  return true;
};

/** Keeps one heredoc body line as code, closing the heredoc at its delimiter. */
const readHeredocLine = (
  state: ShellState,
  {delimiter, isTabStripped}: Heredoc,
  line: string
): void => {
  const ending = isTabStripped ? line.replace(/^\t+/, '') : line;

  state.kept.push(line);
  state.codeLines.push(true);
  if (ending === delimiter) state.heredoc = undefined;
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
    codeLines: lines.slice(0, bodyStart).map(() => true),
    commentLines: [],
    comments: [],
    isContinuation: false,
    isWordOpen: false,
    kept: lines.slice(0, bodyStart),
    placements: [],
    stack: [],
  };

  for (const line of lines.slice(bodyStart)) {
    if (state.heredoc !== undefined) {
      readHeredocLine(state, state.heredoc, line);
    } else if (!readShellLine(state, line)) {
      return undefined;
    }
  }

  return state.heredoc === undefined && state.stack.length === 0 ?
      {
        anchors: state.anchors,
        code: state.kept.join('\n'),
        comments: state.comments,
        gaps: gapsToCode(state.codeLines, state.commentLines),
        placements: state.placements,
      }
    : undefined;
};
