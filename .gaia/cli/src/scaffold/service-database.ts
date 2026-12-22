import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import type {DerivedNames} from './service-names.js';

/** A planned edit to a mock barrel; `next` is `undefined` when nothing changes. */
export type BarrelPlan = {next: string | undefined; path: string};

/** The entries of a comma-separated list, with blank ones dropped. */
export const splitEntries = (list: string): string[] =>
  list.split(',').flatMap((token) => {
    const trimmed = token.trim();

    return trimmed.length > 0 ? [trimmed] : [];
  });

// Database barrel insert

const insertImportAlphabetically = (
  source: string,
  importLine: string
): string => {
  const lines = source.split('\n');
  const importPattern = /^import\s.*from\s+'\.\/[^']+\/data';$/u;
  let firstImportIndex = -1;
  let lastImportIndex = -1;
  let insertIndex = -1;

  for (const [index, line] of lines.entries()) {
    if (importPattern.test(line)) {
      if (firstImportIndex === -1) firstImportIndex = index;
      lastImportIndex = index;

      if (insertIndex === -1 && importLine.localeCompare(line) < 0) {
        insertIndex = index;
      }
    }
  }

  if (firstImportIndex === -1) {
    // No data imports yet; insert before the first non-import / non-comment
    // line so the new import lives at the top of the file (after any leading
    // comment block).
    let topInsert = 0;

    while (
      topInsert < lines.length &&
      (lines[topInsert]?.startsWith('//') ||
        lines[topInsert]?.trim().length === 0)
    ) {
      topInsert += 1;
    }

    return [
      ...lines.slice(0, topInsert),
      importLine,
      '',
      ...lines.slice(topInsert),
    ].join('\n');
  }

  const target = insertIndex === -1 ? lastImportIndex + 1 : insertIndex;

  return [...lines.slice(0, target), importLine, ...lines.slice(target)].join(
    '\n'
  );
};

// A `resetTestData` arrow whose block body is empty (`=> {}`) or holds only
// `await resetX();` statements, the shape a hand-registered collection takes.
const SEQUENTIAL_RESET_BODY =
  /(resetTestData = async \(\): Promise<void> =>\s*)\{((?:\s*await reset\w+\(\);)*\s*)\}/u;

// Rewrite that body as one `Promise.all([...])` so the insert below has a
// region to extend. Any other body is left alone and the safety net reports it.
const normalizeResetBody = (source: string): string =>
  source.replace(
    SEQUENTIAL_RESET_BODY,
    (_whole, head: string, body: string) => {
      const calls = body.match(/reset\w+\(\)/gu) ?? [];

      return `${head}{\n  await Promise.all([${calls.join(', ')}]);\n}`;
    }
  );

const insertResetCallAlphabetically = (
  source: string,
  derived: DerivedNames
): string => {
  // Match either `Promise.all([])` (empty) or `Promise.all([a(), b(), ...])`.
  const pattern = /Promise\.all\(\[([^\]]*)\]\)/u;
  const match = pattern.exec(source);

  if (match === null) return source;
  const [, rawInner] = match;

  if (rawInner === undefined) return source;
  const inner = rawInner.trim();
  const newCall = `reset${derived.Plural}()`;

  if (inner.length === 0) {
    return source.replace(pattern, `Promise.all([${newCall}])`);
  }

  const calls = splitEntries(inner);

  if (calls.includes(newCall)) return source;
  calls.push(newCall);
  calls.sort((leftCall, rightCall) => leftCall.localeCompare(rightCall));
  const replaced = `Promise.all([${calls.join(', ')}])`;

  return source.replace(pattern, replaced);
};

const insertCollectionExportAlphabetically = (
  source: string,
  derived: DerivedNames
): string => {
  // Two forms exist in the wild:
  //   1. Empty seed:    `export default {} as Record<string, never>;`
  //   2. Populated:     `export default {a, b, ...};` (single-line)
  // Both are normalized to the populated single-line form here.
  const seedPattern = /export default \{\} as Record<string, never>;/u;

  if (source.includes('export default {} as Record<string, never>;')) {
    return source.replace(seedPattern, `export default {${derived.plural}};`);
  }

  const populatedPattern = /export default \{([^}]*)\};/u;
  const match = populatedPattern.exec(source);

  if (match === null) return source;
  const [, rawInner] = match;

  if (rawInner === undefined) return source;
  const inner = rawInner.trim();
  const collections = splitEntries(inner);

  if (collections.includes(derived.plural)) return source;
  collections.push(derived.plural);
  collections.sort((leftCollection, rightCollection) =>
    leftCollection.localeCompare(rightCollection)
  );

  return source.replace(
    populatedPattern,
    `export default {${collections.join(', ')}};`
  );
};

type ApplyDatabaseEditsArgs = {
  derived: DerivedNames;
  importLine: string;
  resetCall: string;
  source: string;
};

const applyDatabaseEdits = (args: ApplyDatabaseEditsArgs): string => {
  const {derived, importLine, resetCall, source} = args;
  let next = source;
  next = insertImportAlphabetically(next, importLine);

  if (!next.includes(resetCall)) {
    next = insertResetCallAlphabetically(normalizeResetBody(next), derived);
  }
  next = insertCollectionExportAlphabetically(next, derived);

  // Diff-safety net: each of the three inserts is regex-driven and
  // returns `source` unchanged when its target region is missing. A
  // partial application (e.g. the import landed but the `Promise.all`
  // region didn't match) would otherwise be written out as a silently
  // broken barrel. Verify all three regions actually carry the new
  // entries before the caller writes the file; fail loudly otherwise.
  const collectionEntry = new RegExp(
    String.raw`export default \{[^}]*\b${derived.plural}\b`,
    'u'
  ).test(next);

  if (
    !next.includes(importLine) ||
    !next.includes(resetCall) ||
    !collectionEntry
  ) {
    throw new Error(
      'database barrel edit did not apply cleanly: expected import, ' +
        `${resetCall} in the resetTestData Promise.all, and ` +
        `"${derived.plural}" in the default export. ` +
        'Register the collection by hand or fix test/mocks/database.ts.'
    );
  }

  return next;
};

/**
 * Compute the new collection registration for `test/mocks/database.ts`,
 * preserving alphabetical order of registered collections.
 *
 * The barrel has three load-bearing regions we mutate:
 *   1. Imports of `{collection, resetCollection} from './<name>/data'`.
 *   2. The `Promise.all([...])` argument list inside `resetTestData`.
 *   3. The `default` export object that maps `{<name>}`.
 *
 * Returns `undefined` when the barrel is absent, else its path and the new
 * text (`next` is `undefined` when it already registers the collection). Throws when the
 * edit cannot apply. Planned before any scaffold file is written, so a barrel
 * the edit cannot apply to leaves the tree untouched.
 */
export const planDatabaseBarrel = (
  repoRoot: string,
  derived: DerivedNames
): BarrelPlan | undefined => {
  const databasePath = path.join(repoRoot, 'test', 'mocks', 'database.ts');

  if (!existsSync(databasePath)) return undefined;
  const raw = readFileSync(databasePath, 'utf8');
  const importLine = `import {${derived.plural}, reset${derived.Plural}} from './${derived.name}/data';`;
  const resetCall = `reset${derived.Plural}()`;

  if (raw.includes(importLine)) return {next: undefined, path: databasePath};

  const next = applyDatabaseEdits({
    derived,
    importLine,
    resetCall,
    source: raw,
  });

  return {next: next === raw ? undefined : next, path: databasePath};
};
