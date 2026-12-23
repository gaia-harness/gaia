import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {escapeRegExp} from '../util/escape-regexp.js';
import {splitEntries} from './service-database.js';
import type {BarrelPlan} from './service-database.js';
import type {DerivedNames} from './service-names.js';

const IMPORT_END = /^(?:import\s|\}).*['"][^'"]+['"];?$/u;
const RELATIVE_IMPORT = /^import\s.*from\s+['"](\.\/[^'"]+)['"];?$/u;

// The frontend's Prettier print width, past which its `pnpm lint` wants one
// array entry per line.
const MAX_LINE_LENGTH = 80;

/**
 * `index` moved above any comment sitting directly on the line before it, so a
 * lint directive stays attached to the import it was written for.
 */
const aboveComments = (lines: readonly string[], index: number): number => {
  const previous = lines[index - 1]?.trim();

  if (previous?.startsWith('//')) return aboveComments(lines, index - 1);
  if (!previous?.endsWith('*/')) return index;
  const open = lines
    .slice(0, index)
    .findLastIndex((line) => line.includes('/*'));

  return lines[open]?.trim().startsWith('/*') ?
      aboveComments(lines, open)
    : index;
};

const insertImport = (
  source: string,
  importLine: string,
  specifier: string
): string => {
  const lines = source.split('\n');
  const nextImport = lines.findIndex((line) => {
    const existing = RELATIVE_IMPORT.exec(line)?.[1];

    return existing !== undefined && specifier.localeCompare(existing) < 0;
  });
  const target =
    nextImport === -1 ?
      lines.findLastIndex((line) => IMPORT_END.test(line)) + 1
    : aboveComments(lines, nextImport);

  return lines.toSpliced(target, 0, importLine).join('\n');
};

// Only plain names and spreads of them: an array holding anything else (an
// inline handler, a comment) is one a text edit cannot safely extend.
const HANDLERS_ARRAY =
  /(const handlers\b[^=]*=\s*\[)((?:\s*(?:\.\.\.)?[\w$]+\s*,)*\s*(?:(?:\.\.\.)?[\w$]+\s*)?)\]/u;

// Strings and regular expressions are matched too, so a `//` or `/*` inside one
// is not read as a comment.
const LITERAL_OR_COMMENT =
  /(?<literal>(?<quote>["'`])(?:\\.|(?!\k<quote>)[^\\])*\k<quote>|(?<=[\s(,:=[])\/(?![\s*/])(?:\\.|\[(?:\\.|[^\\\]])*\]|[^\n/[\\])+\/)|\/\/.*|\/\*[\s\S]*?\*\//gu;

const withoutComments = (source: string): string =>
  source.replaceAll(LITERAL_OR_COMMENT, '$<literal>');

const withoutLineComments = (source: string): string =>
  source.replaceAll(LITERAL_OR_COMMENT, (match) =>
    match.startsWith('//') ? '' : match
  );

const bareName = (entry: string): string => entry.replace(/^\.{3}/u, '');

// Inserts at the alphabetical position rather than sorting, because MSW answers
// with the first handler that matches and a project may rely on its own order.
const insertSpread = (source: string, spread: string): string | undefined => {
  const match = HANDLERS_ARRAY.exec(source);

  if (match === null) return undefined;
  const [whole, head = '', inner = ''] = match;
  const entries = splitEntries(inner);
  const next = entries.findIndex(
    (entry) => bareName(spread).localeCompare(bareName(entry)) < 0
  );
  const updated = entries.toSpliced(
    next === -1 ? entries.length : next,
    0,
    spread
  );

  const oneLine = `${head}${updated.join(', ')}]`;
  // The line Prettier measures runs from the last newline before the entries
  // to the end of the source line `]` sits on. It leaves out a trailing `//`
  // comment and counts a trailing block comment.
  const before = `${source.slice(0, match.index)}${oneLine}`;
  const [rest = ''] = source.slice(match.index + whole.length).split('\n', 1);
  const width =
    before.length -
    before.lastIndexOf('\n') -
    1 +
    withoutLineComments(rest).trimEnd().length;
  const lines = updated.map((entry) => `  ${entry},\n`).join('');
  const replacement = width <= MAX_LINE_LENGTH ? oneLine : `${head}\n${lines}]`;

  return source.replace(whole, () => replacement);
};

/** The `handlers` declaration, up to the next unindented line that does not continue it. */
const HANDLERS_DECLARATION =
  /^(?:export\s+)?const handlers\b[\s\S]*?(?=^[^\s).>\]}]|(?![\s\S]))/mu;

/** An array default export, ending where `HANDLERS_DECLARATION` would. */
const DEFAULT_EXPORT_ARRAY =
  /^export default\s*\[[\s\S]*?(?=^[^\s).>\]}]|(?![\s\S]))/mu;

/** `export default handlers`, or the same export written with `as default`. */
const DEFAULT_EXPORT_HANDLERS =
  /^export\s+default\s+handlers\b(?!\s*[.([?])|^export\s*\{[^}]*\bhandlers\s+as\s+default\b/mu;

/**
 * The local names of the default imports `code` has from `./<name>` or
 * `test/mocks/<name>`, with or without `/index`. The default export is the
 * service's handlers, so an import of any other export is not listed.
 */
const handlerImportNames = (code: string, name: string): string[] =>
  [
    ...code.matchAll(
      new RegExp(
        String.raw`^import\s+(?!type\s)(?:([\w$]+)|\{[^}]*\bdefault\s+as\s+([\w$]+))[^'";]*['"](?:\./|test/mocks/)${escapeRegExp(name)}(?:/index)?['"]`,
        'gmu'
      )
    ),
  ].flatMap(([, defaultName, alias]) => defaultName ?? alias ?? []);

/**
 * Whether `source` imports the service's handlers and spreads them in a
 * `handlers` it default-exports, directly or in the default-exported array, or
 * in the default-exported array when it declares no `handlers`.
 */
const isRegistered = (source: string, name: string): boolean => {
  const code = withoutComments(source);
  const handlersDeclaration = HANDLERS_DECLARATION.exec(code)?.[0];
  const defaultArray = DEFAULT_EXPORT_ARRAY.exec(code)?.[0] ?? '';

  if (
    handlersDeclaration !== undefined &&
    !DEFAULT_EXPORT_HANDLERS.test(code) &&
    !/\.\.\.handlers(?![\w$.([])/u.test(defaultArray)
  ) {
    return false;
  }
  const declaration = handlersDeclaration ?? defaultArray;

  return handlerImportNames(code, name).some((importName) =>
    new RegExp(
      String.raw`\.\.\.${escapeRegExp(importName)}(?![\w$])`,
      'u'
    ).test(declaration)
  );
};

const isNameTaken = (source: string, name: string): boolean =>
  new RegExp(
    [
      String.raw`^import\s[^'"]*\b${name}\b[^'"]*['"]`,
      String.raw`\b(?:const|let|var|function|class)\s+${name}\b`,
      // A destructuring pattern; `name:` is a property key, not a binding.
      String.raw`\b(?:const|let|var)\s*[{[](?:[^;=]|=[^;,{}[\]]*,)*?(?<![\w$])${name}(?![\w$])(?!\s*:)`,
      // A later name in a multi-name declaration.
      String.raw`\b(?:const|let|var)\s[^;]*?,\s*${name}\s*(?:;|=(?![=>]))`,
    ].join('|'),
    'mu'
  ).test(source);

// Detection reads text, so a service registered by unusual source can end up
// here too: the message must not assume the registration is missing. It asks for
// the spread first because source after it cannot hide it.
const unconfirmedError = (
  name: string,
  cause: string,
  registration: {importLine?: string; importName: string}
): Error => {
  const {importLine, importName} = registration;
  const addImport =
    importLine === undefined ? '' : `add \`${importLine}\` and `;

  return new Error(
    `Could not confirm that test/mocks/index.ts registers the ${name} handlers: ` +
      `${cause}. Nothing was written. If the file already registers them, it ` +
      `needs no change. To let this command go on, ${addImport}put ` +
      `\`...${importName}\` first in the default-exported \`handlers\` array, declared with ` +
      '`const handlers` or `export const handlers` at the start of a line and ' +
      'exported with `export default handlers;`, then run it again.'
  );
};

/**
 * Compute the new service's registration in `test/mocks/index.ts`: its import,
 * and its handlers spread into the `handlers` array.
 *
 * Same contract as `planDatabaseBarrel`: `undefined` when the file is absent,
 * `next` is `undefined` when the service is already registered, and an edit
 * that cannot apply throws before any scaffold file is written.
 */
export const planHandlerList = (
  repoRoot: string,
  derived: DerivedNames
): BarrelPlan | undefined => {
  const handlersPath = path.join(repoRoot, 'test', 'mocks', 'index.ts');

  if (!existsSync(handlersPath)) return undefined;
  const raw = readFileSync(handlersPath, 'utf8');
  const specifier = `./${derived.name}`;

  if (isRegistered(raw, derived.name)) {
    return {next: undefined, path: handlersPath};
  }
  const code = withoutComments(raw);
  const [existingName] = handlerImportNames(code, derived.name);

  if (existingName === undefined && isNameTaken(code, derived.plural)) {
    throw unconfirmedError(
      derived.name,
      `the name ${derived.plural} is already in use there`,
      {
        importLine: `import <another name> from '${specifier}';`,
        importName: '<another name>',
      }
    );
  }
  const importLine = `import ${derived.plural} from '${specifier}';`;
  const importName = existingName ?? derived.plural;
  const withSpread = insertSpread(raw, `...${importName}`);
  const next =
    withSpread === undefined || existingName !== undefined ?
      withSpread
    : insertImport(withSpread, importLine, specifier);

  // The edit matches text, so it can land in a comment: check that it registered.
  if (next === undefined || !isRegistered(next, derived.name)) {
    throw unconfirmedError(
      derived.name,
      'no default-exported `handlers` array of plain names could be extended there',
      existingName === undefined ? {importLine, importName} : {importName}
    );
  }

  return {next, path: handlersPath};
};
