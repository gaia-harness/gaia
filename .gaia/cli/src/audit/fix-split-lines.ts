/**
 * Whether a split only moved code: a comparison of line counts per text, which
 * catches a rewritten, added or lost line, though not a reordered one or a
 * dropped blank one.
 */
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

const SCRIPT_COMMENT = /^\s*(?:\/\/|\/\*|\*(?:[\s/]|$))/;
const HASH_COMMENT = /^\s*#/;

const isScript = (file: string): boolean => SCRIPT_FILE.test(file);

const withoutWiring = (file: string, text: string): string =>
  isScript(file) ?
    [IMPORT_STATEMENT, EXPORT_FROM, EXPORT_LIST].reduce(
      (rest, pattern) => rest.replaceAll(pattern, ''),
      text
    )
  : text;

/** The modules a script's text imports or re-exports from. */
const modulesOf = (file: string, text = ''): string[] =>
  isScript(file) ?
    [IMPORT_STATEMENT, EXPORT_FROM]
      .flatMap((pattern) => [...text.matchAll(pattern)])
      .flatMap(([statement]) => MODULE_SPECIFIER.exec(statement)?.[1] ?? [])
  : [];

// A moved declaration may gain `export`, so the word is left out of the line.
const codeLines = (file: string, text = ''): string[] =>
  withoutWiring(file, text)
    .split('\n')
    .map((line) => (isScript(file) ? line.replace(/^export /, '') : line))
    .filter((line) => line.trim() !== '');

const isAddable = (file: string, line: string): boolean =>
  isScript(file) ?
    SCRIPT_COMMENT.test(line)
  : HASH_COMMENT.test(line) || SOURCE_LINE.test(line);

/**
 * Why `changes` are not a pure move out of `overLimit` into new files, or
 * undefined when they are: every line an over-limit file lost, imports, export
 * lists and re-exports aside, stands in a new file; every module it imported or
 * re-exported from is still named by it or a new file; and every other line added
 * is an import, an export list, a re-export, a source line or a comment. A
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

  if (unmoved !== undefined) return `a line was lost or changed: ${unmoved}`;

  const inCreated = created.flatMap(({after, file}) => modulesOf(file, after));
  // Per file: another split file's import of the same module keeps nothing here.
  const [dropped] = shrunk.flatMap(({after, before, file}) => {
    const kept = new Set([...inCreated, ...modulesOf(file, after)]);

    return modulesOf(file, before).filter((module) => !kept.has(module));
  });

  if (dropped !== undefined) return `an import was lost: ${dropped}`;

  // A line that moved is taken off once for each time it was lost.
  let moved = lost;

  for (const {after, file} of createdLines) {
    const added = linesLeft(after, moved).find(
      (line) => !isAddable(file, line)
    );

    if (added !== undefined) return `${file} gained a line: ${added}`;

    moved = linesLeft(moved, after);
  }

  for (const {after, before, file} of shrunkLines) {
    const added = linesLeft(after, before).find(
      (line) => !isAddable(file, line)
    );

    if (added !== undefined) return `${file} gained a line: ${added}`;
  }

  return undefined;
};
