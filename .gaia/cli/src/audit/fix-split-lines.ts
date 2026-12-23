/**
 * Whether a split only moved code: a comparison of line counts per text, which
 * catches a rewritten, added or lost line, though not a reordered one or a
 * dropped blank one.
 */
import path from 'node:path';
import {linesLeft} from '../util/lines-left.js';

/** One path a split changed; a text is undefined where the file is absent. */
export type SplitChange = {
  after: string | undefined;
  before: string | undefined;
  file: string;
};

const SCRIPT_FILE = /\.(?:[cm]?js|ts)$/;

// Whole statements, since the formatter wraps a long one over several lines. A
// dynamic `import(...)` is code and stays.
const IMPORT_STATEMENT =
  /^import\s(?:[^'";]*\sfrom\s)?\s*['"][^'"\n]+['"][^;\n]*(?:;[\t ]*)?$/gm;
const EXPORT_FROM = /^export\s[^'"=;()]*\sfrom\s+['"][^'"\n]+['"];?[\t ]*$/gm;
const EXPORT_LIST = /^export\s+(?:type\s+)?\{[^}]*\};?[\t ]*$/gm;
const MODULE_SPECIFIER = /['"]([^'"\n]+)['"]/;

// The path and at most an exit on failure: another command on the line is code.
const SOURCE_LINE =
  /^\s*(?:source|\.|load)\s[^&;`|]+(?:\|\|\s*(?:exit|return)(?:\s+\d+)?\s*)?$/;

// Prefixes on a script line's compared text, so that commenting code out, or
// back in, changes the line: a line that is all comment, and one that starts
// inside a comment and also holds code.
const COMMENT_MARK = '\u0000';
const PARTIAL_COMMENT_MARK = '\u0001';
const HASH_COMMENT = /^\s*#/;

const isScript = (file: string): boolean => SCRIPT_FILE.test(file);

// What in script code can hold a backtick or a brace, so that each is read as
// text there.
const CODE_TOKEN =
  /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:\\.|[^'\\\n])*'?|"(?:\\.|[^"\\\n])*"?|\/(?:\\.|\[(?:\\.|[^\\\]\n])*\]|[^\n/[\\])+\/|[{}`]/g;
const TEMPLATE_TOKEN = /\\[\s\S]|\$\{|`/g;
// What a `/` follows when it opens a regular expression and does not divide.
const BEFORE_EXPRESSION = '\n!%&(*+,-:;<=>?[^{|}~';

type Span = readonly [start: number, end: number];

const isDivision = (text: string, slash: number): boolean => {
  let end = slash;

  while (text[end - 1] === ' ' || text[end - 1] === '\t') end -= 1;

  return (
    end > 0 &&
    !BEFORE_EXPRESSION.includes(text.charAt(end - 1)) &&
    !text.slice(0, end).endsWith('return')
  );
};

/** The next token from `position`, a division sign standing for itself. */
const nextToken = (
  text: string,
  position: number,
  isTemplate: boolean
): undefined | {end: number; index: number; token: string} => {
  const pattern = new RegExp(isTemplate ? TEMPLATE_TOKEN : CODE_TOKEN);

  pattern.lastIndex = position;

  const match = pattern.exec(text);

  if (match === null) return undefined;

  const [token] = match;
  const {index} = match;
  const isRegexShaped =
    token.startsWith('/') && !token.startsWith('//') && token[1] !== '*';

  return isRegexShaped && isDivision(text, index) ?
      {end: index + 1, index, token: '/'}
    : {end: pattern.lastIndex, index, token};
};

/** Where the comments and the outermost template literals of a script's `text` stand. */
const scanSpans = (text: string): {comments: Span[]; templates: Span[]} => {
  const comments: Span[] = [];
  const spans: Span[] = [];
  // True for a template literal, false for a brace in code.
  const open: boolean[] = [];
  let start = 0;
  let next = nextToken(text, 0, false);

  while (next !== undefined) {
    const {end, index, token} = next;

    if (token === '`' && open.at(-1) === true) {
      open.pop();

      if (!open.includes(true)) spans.push([start, end]);
    } else if (token === '`') {
      if (!open.includes(true)) start = index;
      open.push(true);
    } else if (token === '{' || token === '${') {
      open.push(false);
    } else if (token === '}') {
      open.pop();
    } else if (token.startsWith('//') || token.startsWith('/*')) {
      comments.push([index, end]);
    }

    next = nextToken(text, end, open.at(-1) === true);
  }

  if (open.includes(true)) spans.push([start, text.length]);

  return {comments, templates: spans};
};

const isInside = (spans: readonly Span[], offset: number): boolean =>
  spans.some(([start, end]) => offset > start && offset < end);

const blankSpans = (text: string, spans: readonly Span[]): string =>
  spans.reduceRight(
    (rest, [start, end]) =>
      rest.slice(0, start) +
      rest.slice(start, end).replaceAll(/[^\n]/g, ' ') +
      rest.slice(end),
    text
  );

// A statement inside a template literal is fixture text, and one inside a
// comment or opening a comment that runs past it is compared as written.
const withoutWiring = (file: string, text: string): string =>
  isScript(file) ?
    [IMPORT_STATEMENT, EXPORT_FROM, EXPORT_LIST].reduce((rest, pattern) => {
      const {comments, templates} = scanSpans(rest);

      return rest.replaceAll(pattern, (statement: string, offset: number) => {
        const statementEnd = offset + statement.length;
        const isKept =
          isInside(templates, offset) ||
          isInside(comments, offset) ||
          comments.some(
            ([start, end]) =>
              start >= offset && start < statementEnd && end > statementEnd
          );

        return isKept ? statement : '';
      });
    }, text)
  : text;

/** The modules a script's text imports or re-exports from. */
const modulesOf = (file: string, text = ''): string[] => {
  if (!isScript(file)) return [];

  const {comments, templates} = scanSpans(text);

  return [IMPORT_STATEMENT, EXPORT_FROM]
    .flatMap((pattern) => [...text.matchAll(pattern)])
    .filter(
      ({index}) => !isInside(templates, index) && !isInside(comments, index)
    )
    .flatMap(([statement]) => MODULE_SPECIFIER.exec(statement)?.[1] ?? []);
};

// A moved declaration may gain `export`, so the word is left out of the line.
const codeLines = (file: string, text = ''): string[] => {
  const rest = withoutWiring(file, text);
  const lines = rest.split('\n');

  if (!isScript(file)) return lines.filter((line) => line.trim() !== '');

  const {comments, templates} = scanSpans(rest);
  const code = blankSpans(rest, comments).split('\n');
  let offset = 0;

  return lines.flatMap((line, row) => {
    const start = offset;
    offset += line.length + 1;

    if (line.trim() === '') return [];
    if (code[row]?.trim() === '') return [`${COMMENT_MARK}${line}`];
    if (isInside(comments, start)) return [`${PARTIAL_COMMENT_MARK}${line}`];

    return [isInside(templates, start) ? line : line.replace(/^export /, '')];
  });
};

// A compared line as the file spells it, less any `export`.
const shownLine = (line: string): string =>
  line.startsWith(COMMENT_MARK) || line.startsWith(PARTIAL_COMMENT_MARK) ?
    line.slice(1)
  : line;

const moduleStem = (file: string): string => file.replace(SCRIPT_FILE, '');

const isAddable = (file: string, line: string): boolean =>
  isScript(file) ?
    line.startsWith(COMMENT_MARK)
  : HASH_COMMENT.test(line) || SOURCE_LINE.test(line);

/**
 * Why `changes` are not a pure move out of `overLimit` into new files, or
 * undefined when they are: every line an over-limit file lost, imports, export
 * lists and re-exports aside, stands in a new file; every module it imported or
 * re-exported from is still named by it or a new file made from it; a statement
 * inside a template literal counts as a line; and every other line added
 * is an import, an export list, a re-export, a source line or a comment. A
 * script line commented out, or back in, is a changed line, and a comment that
 * shares its line with code is not a comment line. A
 * declaration may gain or lose `export`. A dropped export or imported name is
 * not checked here: the typecheck catches it in TypeScript, and nothing does in
 * a plain JavaScript file.
 */
export const splitProblem = (
  changes: readonly SplitChange[],
  overLimit: readonly string[]
): string | undefined => {
  const created = changes.filter(({before}) => before === undefined);
  const shrunk = changes.filter(({before}) => before !== undefined);
  const stranger = shrunk.find(
    ({after, file}) => after === undefined || !overLimit.includes(file)
  );

  if (stranger !== undefined) {
    return `the split changed ${stranger.file}, which is not over the limit, or deleted it`;
  }

  if (created.length === 0) return 'no new file was made';

  const shrunkLines = shrunk.map(({after, before, file}) => ({
    after: codeLines(file, after),
    before: codeLines(file, before),
    file,
  }));
  const createdLines = created.map(({after, file}) => ({
    after: codeLines(file, after),
    file,
  }));
  const lost = shrunkLines.flatMap(({after, before}) =>
    linesLeft(before, after)
  );
  const received = createdLines.flatMap(({after}) => after);
  const [unmoved] = linesLeft(lost, received);

  if (unmoved !== undefined) {
    return `a line was lost or changed: ${shownLine(unmoved)}`;
  }

  // Per file: another split file's imports keep nothing here, its new file's
  // included. A new file speaks for a shrunk one that imports it, or whose
  // lines it holds that no other shrunk file lost.
  const [dropped] = shrunk.flatMap(({after, before, file}) => {
    const own = modulesOf(file, after);
    const imported = new Set(
      own.map((module) =>
        moduleStem(path.posix.join(path.posix.dirname(file), module))
      )
    );
    const lostHere = linesLeft(codeLines(file, before), codeLines(file, after));
    const lostElsewhere = new Set(linesLeft(lost, lostHere));
    const onlyLostHere = new Set(
      lostHere.filter((line) => !lostElsewhere.has(line))
    );
    const homes = created.filter(
      (home) =>
        imported.has(moduleStem(home.file)) ||
        codeLines(home.file, home.after).some((line) => onlyLostHere.has(line))
    );
    const kept = new Set([
      ...own,
      ...homes.flatMap((home) => modulesOf(home.file, home.after)),
    ]);

    return modulesOf(file, before).filter((module) => !kept.has(module));
  });

  if (dropped !== undefined) return `an import was lost: ${dropped}`;

  // A line that moved is taken off once for each time it was lost.
  let moved = lost;

  for (const {after, file} of createdLines) {
    const added = linesLeft(after, moved).find(
      (line) => !isAddable(file, line)
    );

    if (added !== undefined) {
      return `${file} gained a line: ${shownLine(added)}`;
    }

    moved = linesLeft(moved, after);
  }

  for (const {after, before, file} of shrunkLines) {
    const added = linesLeft(after, before).find(
      (line) => !isAddable(file, line)
    );

    if (added !== undefined) {
      return `${file} gained a line: ${shownLine(added)}`;
    }
  }

  return undefined;
};
