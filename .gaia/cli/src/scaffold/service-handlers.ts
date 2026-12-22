import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {escapeRegExp} from '../util/escape-regexp.js';
import {splitEntries} from './service-database.js';
import type {BarrelPlan} from './service-database.js';
import type {DerivedNames} from './service-names.js';

const IMPORT_END = /^(?:import\s|\}).*['"][^'"]+['"];?$/u;
const RELATIVE_IMPORT = /^import\s.*from\s+['"](\.\/[^'"]+)['"];?$/u;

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
    : nextImport;

  return lines.toSpliced(target, 0, importLine).join('\n');
};

// Only plain names and spreads of them: an array holding anything else (an
// inline handler, a comment) is one a text edit cannot safely extend.
const HANDLERS_ARRAY =
  /(const handlers\b[^=]*=\s*\[)((?:\s*(?:\.\.\.)?[\w$]+\s*,)*\s*(?:(?:\.\.\.)?[\w$]+\s*)?)\]/u;

// Inserts at the alphabetical position rather than sorting, because MSW answers
// with the first handler that matches and a project may rely on its own order.
const insertSpread = (source: string, spread: string): string | undefined => {
  const match = HANDLERS_ARRAY.exec(source);

  if (match === null) return undefined;
  const [whole, head = '', inner = ''] = match;
  const entries = splitEntries(inner);
  const next = entries.findIndex((entry) => spread.localeCompare(entry) < 0);
  const updated = entries.toSpliced(
    next === -1 ? entries.length : next,
    0,
    spread
  );

  return source.replace(whole, () => `${head}${updated.join(', ')}]`);
};

/** The local name `source` already imports the service's handlers under. */
const importedName = (source: string, specifier: string): string | undefined =>
  new RegExp(
    String.raw`^import\s+([\w$]+)\s+from\s+['"]${escapeRegExp(specifier)}['"]`,
    'mu'
  ).exec(source)?.[1];

const isNameTaken = (source: string, name: string): boolean =>
  new RegExp(
    String.raw`^import\s[^'"]*\b${name}\b[^'"]*['"]|\b(?:const|let|var|function)\s+${name}\b`,
    'mu'
  ).test(source);

const editError = (
  cause: string,
  shownName: string,
  specifier: string
): Error =>
  new Error(
    `test/mocks/index.ts could not be edited: ${cause}. Register the ` +
      `handlers by hand with \`import ${shownName} from '${specifier}';\` ` +
      `and \`...${shownName}\` in the array, then run this command again.`
  );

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
  const existingName = importedName(raw, specifier);
  const spread = `...${existingName ?? derived.plural}`;

  if (
    existingName !== undefined &&
    new RegExp(
      String.raw`\.\.\.${escapeRegExp(existingName)}(?![\w$])`,
      'u'
    ).test(raw)
  ) {
    return {next: undefined, path: handlersPath};
  }

  if (existingName === undefined && isNameTaken(raw, derived.plural)) {
    throw editError(
      `the name ${derived.plural} is already in use there`,
      '<another name>',
      specifier
    );
  }
  const withSpread = insertSpread(raw, spread);

  if (withSpread === undefined) {
    throw editError(
      'it has no `handlers` array of plain names to extend',
      derived.plural,
      specifier
    );
  }

  return {
    next:
      existingName === undefined ?
        insertImport(
          withSpread,
          `import ${derived.plural} from '${specifier}';`,
          specifier
        )
      : withSpread,
    path: handlersPath,
  };
};
