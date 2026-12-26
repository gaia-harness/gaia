#!/usr/bin/env node
/**
 * Runs ESLint with a cache that is reused only while the files its key covers
 * are unchanged. ESLint keys a cache entry on the file itself
 * and its config, but a type-aware rule judges a file by the types it
 * imports, so ESLint alone keeps a clean verdict for an unchanged file whose
 * imported types changed. The cache file is therefore named by a hash of those
 * inputs, and a run with a different hash starts cold. A run whose inputs
 * change before ESLint exits, by an edit or by its own `--fix`, keeps no cache.
 *
 * Usage: node eslint-keyed-cache.mjs <cache-directory> [eslint arguments...]
 *
 * The working directory names the package being linted, and `eslint` must be on
 * PATH; a package script provides both.
 */
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
);

// The key covers each file under the linted package (its output aside), under
// `packages/`, whose sources a package can import, and at the workspace root,
// plus the lockfiles and workspace file. A transient file is left out wherever
// it sits. A type or config file anywhere else, such as in a sibling app, is not
// covered, and neither is one reached through a symlinked directory, which is
// not followed. Stylesheets and assets count: a lint rule reads the stylesheet,
// and an import of an asset must resolve. A file of any other type counts by its
// path alone, so adding, deleting or renaming one starts cold while editing it
// does not.
const sharedSourceDirectory = 'packages';
const dependencyFiles = [
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  // What is installed, which lags the lockfile until `pnpm install` runs.
  'node_modules/.pnpm/lock.yaml',
];
// The dot files are formatter settings, which lint also reads.
const contentFileNames =
  /(?:\.(?:[cm]?[jt]sx?|json|ya?ml|css|svg|png|jpe?g|gif|webp|avif|ico|woff2?)|^\.(?:editorconfig|prettierignore|prettierrc))$/u;
const ignoredDirectories = new Set(['.git', 'node_modules']);
// Editor swap and backup files, logs and Finder metadata come and go by
// themselves, and no source is expected to import them.
const transientFileNames = /(?:\.log|\.sw[a-p]|~|^\.DS_Store)$/u;
// Output that changes without any input changing. Matched from the linted
// package's root only: a source folder can share one of these names.
const outputDirectories = new Set([
  '.playwright/.cache',
  '.playwright/output',
  '.playwright-cli',
  '.vitest',
  'build',
  'coverage',
  'dist',
  'playwright-report',
  'storybook-static',
  'test-results',
]);

const readEntries = (directory) => {
  try {
    return readdirSync(directory, {withFileTypes: true});
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
};

const listInputFiles = (directory, {packageDirectory, recurse = true} = {}) =>
  readEntries(directory).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      const isSkipped =
        !recurse ||
        ignoredDirectories.has(entry.name) ||
        (packageDirectory &&
          outputDirectories.has(
            path
              .relative(packageDirectory, entryPath)
              .replaceAll(path.sep, '/')
          ));

      return isSkipped ? [] : listInputFiles(entryPath, {packageDirectory});
    }

    return transientFileNames.test(entry.name) ? [] : [entryPath];
  });

const hashInputs = (packageDirectory) => {
  // A set: the root listing already holds some of the dependency files.
  const inputs = new Set([
    ...listInputFiles(packageDirectory, {packageDirectory}),
    ...listInputFiles(path.join(repositoryRoot, sharedSourceDirectory)),
    ...listInputFiles(repositoryRoot, {recurse: false}),
    ...dependencyFiles.map((file) => path.join(repositoryRoot, file)),
  ]);
  const files = [...inputs].sort();
  const hash = createHash('sha256');

  for (const file of files) {
    // Skips a dependency file that does not exist, a file removed mid-walk and a
    // symlink that names no file.
    if (!statSync(file, {throwIfNoEntry: false})?.isFile()) continue;
    hash.update(`${path.relative(repositoryRoot, file)}\0`);
    if (!contentFileNames.test(path.basename(file))) continue;
    hash.update(createHash('sha256').update(readFileSync(file)).digest());
  }

  return hash.digest('hex');
};

const cacheKeyName = /^[0-9a-f]{64}$/u;

/** This run's key and cache file, after dropping every other key's cache. */
const prepareCache = (cacheDirectory) => {
  // This deletes there, so a mistyped argument must not name a source path.
  if (!cacheDirectory.split(path.sep).includes('node_modules')) {
    throw new Error('the cache directory must be inside node_modules');
  }
  const key = hashInputs(process.cwd());

  // A plain `--cache-location` on this path leaves a file where the directory goes.
  if (lstatSync(cacheDirectory, {throwIfNoEntry: false})?.isFile()) {
    rmSync(cacheDirectory, {force: true});
  }

  for (const {name} of readEntries(cacheDirectory)) {
    if (name !== key && cacheKeyName.test(name)) {
      rmSync(path.join(cacheDirectory, name), {force: true});
    }
  }

  return {file: path.join(cacheDirectory, key), key};
};

/**
 * Drops the run's cache unless the inputs still hash to its key: its verdicts
 * may come from other sources, and an edit undone later would bring the key back.
 */
const discardIfInputsChanged = ({file, key}) => {
  try {
    if (hashInputs(process.cwd()) === key) return;
  } catch (error) {
    console.error(`eslint-keyed-cache: dropping the cache: ${error.message}`);
  }
  rmSync(file, {force: true});
};

const [cacheDirectory, ...eslintArguments] = process.argv.slice(2);

if (!cacheDirectory) {
  console.error('eslint-keyed-cache: a cache directory is required');
  process.exit(2);
}

let cache;

try {
  cache = prepareCache(path.resolve(cacheDirectory));
} catch (error) {
  // Without a trustworthy key, a cold run is the only sound one.
  console.error(`eslint-keyed-cache: linting without a cache: ${error.message}`);
}

const cacheArguments =
  cache ? ['--cache', '--cache-location', cache.file] : [];
const result = spawnSync('eslint', [...cacheArguments, ...eslintArguments], {
  stdio: 'inherit',
});

if (cache) discardIfInputsChanged(cache);

if (result.error) {
  console.error(`eslint-keyed-cache: ${result.error.message}`);
}
process.exit(result.status ?? 1);
