/**
 * Comment strippers for the prose-only proof: each splits a file into its
 * code and its comments, or refuses (undefined) when it cannot scan the text,
 * so an unclosed quote or heredoc never reads as a comment-only change. The
 * shell and YAML strippers are in `comment-strip-shell.ts` and
 * `comment-strip-yaml.ts`.
 */
/**
 * A file's code with its comments taken out, and the comments. The code is
 * canonical: two texts differing only in comments and in whitespace that
 * carries no meaning in the language give the same string. `anchors[i]` places
 * `comments[i]` in that code: the count of non-whitespace code characters
 * before it, so a comment moved past code gets a new anchor and one moved only
 * across whitespace keeps it. `placements[i]` says whether code shares the
 * comment's line before and after it, which the anchor cannot: a line break is
 * whitespace to it. `gaps[i]` counts the lines from the comment's last line to
 * the next line holding code, so a blank or comment line added or removed
 * between them shows.
 */
export type Stripped = {
  anchors: number[];
  code: string;
  comments: string[];
  gaps: number[];
  placements: string[];
};

/** Lines from `commentLine` down to the next code line; -1 when none follows. */
export const gapsToCode = (
  codeLines: readonly boolean[],
  commentLines: readonly number[]
): number[] => {
  // One reverse pass, so a large file with many comments stays linear.
  const nextCodeLines = Array.from<number>({length: codeLines.length});
  let next = -1;

  for (let line = codeLines.length - 1; line >= 0; line -= 1) {
    nextCodeLines[line] = next;
    if (codeLines[line]) next = line;
  }

  return commentLines.map((commentLine) => {
    const found = nextCodeLines[commentLine] ?? -1;

    return found === -1 ? -1 : found - commentLine;
  });
};

export const placementOf = (before: string, after: string): string =>
  `${before.trim() !== ''}:${after.trim() !== ''}`;

/** The non-whitespace characters of a piece of code, which anchors count. */
export const codeWeight = (code: string): number =>
  code.replaceAll(/\s/g, '').length;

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
  placements: string[];
  /** Each comment's start and end offset in `text`. */
  spans: [number, number][];
  /** The brace depth each open template substitution closes at, innermost last. */
  templates: number[];
  text: string;
  /** `codeWeight(code)`, kept as the code grows so no comment rescans it. */
  weight: number;
};

/** Takes the text from the cursor up to `end` as code. */
const keep = (state: ScriptState, end: number): true => {
  const piece = state.text.slice(state.index, end);

  state.code += piece;
  state.weight += codeWeight(piece);
  state.index = end;

  return true;
};

// Stands in the code for a literal, so collapsing whitespace never reaches one.
const LITERAL_MARK = '\u0001';

/** Takes the text from the cursor up to `end` as a literal. */
const keepLiteral = (state: ScriptState, end: number): true => {
  state.literals.push(state.text.slice(state.index, end));
  state.code += LITERAL_MARK;
  state.weight += 1;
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
  const {anchors, comments, index, placements, spans, text, weight} = state;
  const close =
    isBlock ? text.indexOf('*/', index + 2) : text.indexOf('\n', index);

  if (isBlock && close === -1) return false;

  const end =
    isBlock ? close + 2
    : close === -1 ? text.length
    : close;

  const comment = text.slice(index, end);

  const lineEnd = text.indexOf('\n', end);

  comments.push(comment);
  spans.push([index, end]);
  anchors.push(weight);
  placements.push(
    placementOf(
      text.slice(text.lastIndexOf('\n', index - 1) + 1, index),
      text.slice(end, lineEnd === -1 ? text.length : lineEnd)
    )
  );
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

const scriptGaps = (text: string, spans: [number, number][]): number[] => {
  let withoutComments = '';
  let from = 0;

  for (const [start, end] of spans) {
    withoutComments +=
      text.slice(from, start) +
      text.slice(start, end).replaceAll(/[^\n]/g, ' ');
    from = end;
  }

  withoutComments += text.slice(from);

  // The spans are in order, so each comment's line counts on from the last.
  let line = 0;
  let counted = 0;
  const commentLines = spans.map(([, end]) => {
    line += text.slice(counted, end).split('\n').length - 1;
    counted = end;

    return line;
  });

  return gapsToCode(
    withoutComments.split('\n').map((codeLine) => codeLine.trim() !== ''),
    commentLines
  );
};

/** JavaScript and TypeScript: strings, templates and regexes kept, comments taken out. */
export const stripScript = (text: string): Stripped | undefined => {
  const state: ScriptState = {
    anchors: [],
    braces: 0,
    code: '',
    comments: [],
    index: 0,
    literals: [],
    placements: [],
    spans: [],
    templates: [],
    text,
    weight: 0,
  };

  while (state.index < text.length) {
    if (!readScriptToken(state)) return undefined;
  }

  return state.templates.length === 0 ?
      {
        anchors: state.anchors,
        code: [collapseLines(state.code), ...state.literals].join('\u0000'),
        comments: state.comments,
        gaps: scriptGaps(text, state.spans),
        placements: state.placements,
      }
    : undefined;
};
