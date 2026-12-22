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

  const lineStart = source.lastIndexOf('\n', match.index) + 1;
  const oneLine = `${head}${updated.join(', ')}]`;
  // The trailing 1 is the statement's semicolon.
  const width = match.index - lineStart + oneLine.length + 1;
  const lines = updated.map((entry) => `  ${entry},\n`).join('');
  const replacement = width <= MAX_LINE_LENGTH ? oneLine : `${head}\n${lines}]`;

  return source.replace(whole, () => replacement);
};

type ServiceImports = {
  /** The first default binding, which holds the service's handlers. */
  defaultName: string | undefined;
  /** Every local name bound from the service's mock folder. */
  names: string[];
};

/** What `source` already imports from the service's mock folder, however spelled. */
const serviceImports = (source: string, name: string): ServiceImports => {
  const clauses = source.matchAll(
    new RegExp(
      String.raw`^import\s(?!type\s)([^'";]*)['"](?:\./|test/mocks/)${escapeRegExp(name)}(?:/index)?['"]`,
      'gmu'
    )
  );
  let defaultName: string | undefined;
  const names: string[] = [];

  for (const [, clause = ''] of clauses) {
    const found = /^[\w$]+/u.exec(clause.trim())?.[0];

    if (found !== undefined) {
      defaultName ??= found;
      names.push(found);
    }

    for (const entry of splitEntries(clause.split(/[{}]/u, 2)[1] ?? '')) {
      names.push(entry.split(/\s+/u).at(-1) ?? entry);
    }
  }

  return {defaultName, names};
};

const isSpread = (source: string, name: string): boolean =>
  new RegExp(String.raw`\.\.\.${escapeRegExp(name)}(?![\w$])`, 'u').test(
    source
  );

const isNameTaken = (source: string, name: string): boolean =>
  new RegExp(
    String.raw`^import\s[^'"]*\b${name}\b[^'"]*['"]|\b(?:const|let|var|function)\s+${name}\b`,
    'mu'
  ).test(source);

const editError = (cause: string, byHand: string): Error =>
  new Error(
    `test/mocks/index.ts could not be edited: ${cause}. Register the ` +
      `handlers by hand with ${byHand} in the array, then run this command again.`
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
  const {defaultName: existingName, names} = serviceImports(raw, derived.name);

  if (names.some((name) => isSpread(raw, name))) {
    return {next: undefined, path: handlersPath};
  }

  if (existingName === undefined && isNameTaken(raw, derived.plural)) {
    throw editError(
      `the name ${derived.plural} is already in use there`,
      `\`import <another name> from '${specifier}';\` and \`...<another name>\``
    );
  }
  const withSpread = insertSpread(raw, `...${existingName ?? derived.plural}`);

  if (withSpread === undefined) {
    throw editError(
      'it has no `handlers` array of plain names to extend',
      existingName === undefined ?
        `\`import ${derived.plural} from '${specifier}';\` and \`...${derived.plural}\``
      : `\`...${existingName}\``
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
