#!/usr/bin/env node
/**
 * Runs ESLint with a cache that is reused only while the files its key covers
 * are unchanged. ESLint keys a cache entry on the file itself
 * and its config, but a type-aware rule judges a file by the types it
 * imports, so ESLint alone keeps a clean verdict for an unchanged file whose
 * imported types changed. The cache file is therefore named by a hash of those
 * inputs, and a run with a different hash starts cold. A run whose inputs
 * change before ESLint exits, by an edit or by its own `--fix`, keeps no cache,
 * even when an edit to a file whose content counts is undone by then. A file
 * added and deleted again within the run goes unnoticed.
 * A run that fails keeps no cache either.
 * Nor is the cache of a run killed before that check kept: a marker file names
 * it to the next run, which drops it, and ESLint is killed with the run. A run
 * that finds a marker for its own key still standing uses no cache.
 *
 * Usage: node eslint-keyed-cache.mjs <cache-directory>
 *   [--seed-from <directory>] [eslint arguments...]
 *
 * `--seed-from` starts the run from a copy of the cache another directory holds
 * for the same key, and changes nothing there. lint-staged uses it to reuse the
 * verdicts of an earlier lint without deleting that run's cache.
 *
 * The working directory names the package being linted, and `eslint` must be on
 * PATH; a package script provides both.
 */
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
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
const transientFileNames =
  /(?:\.log|\.sw[a-p]|\.bak|\.orig|~|^#.*#|^\.DS_Store)$/u;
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

// What a sandbox or a closed directory answers for a file it will not show.
const refusedStatCodes = new Set(['EACCES', 'EPERM']);

/**
 * Whether `file` is there to count. A file that counts by its path alone needs
 * no stat, so one that refuses it, such as an app's `.env` in a sandbox, counts.
 */
const isInputFile = (file) => {
  try {
    return statSync(file, {throwIfNoEntry: false})?.isFile() === true;
  } catch (error) {
    const isPathOnly = !contentFileNames.test(path.basename(file));

    if (isPathOnly && refusedStatCodes.has(error.code)) return true;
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

/**
 * The hash of the inputs. A file whose content counts and that was written
 * after `changedAfter` changes it, whatever the file now holds.
 */
const hashInputs = (packageDirectory, {changedAfter = Infinity} = {}) => {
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
    if (!isInputFile(file)) continue;
    hash.update(`${path.relative(repositoryRoot, file)}\0`);
    if (!contentFileNames.test(path.basename(file))) continue;
    hash.update(createHash('sha256').update(readFileSync(file)).digest());
    // The change time too: a restore can put the old modification time back.
    const {ctimeMs, mtimeMs} = statSync(file);
    if (Math.max(ctimeMs, mtimeMs) > changedAfter) hash.update('changed\0');
  }

  return hash.digest('hex');
};

const cacheKeyName = /^[0-9a-f]{64}$/u;

// `<key>.<process id>.running` stands while a run's verdicts are unchecked.
const runMarkerName = /^([0-9a-f]{64})\.(\d+)\.running$/u;

const isRunning = (processId) => {
  try {
    process.kill(processId, 0);

    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

/** Drops the marker and the unchecked cache of each run that was killed. */
const discardKilledRuns = (cacheDirectory) => {
  for (const {name} of readEntries(cacheDirectory)) {
    const [, key, processId] = runMarkerName.exec(name) ?? [];

    // Read before this run writes its marker, so one carrying this process id
    // is an earlier run's, as when containers hand out the same ids.
    const isKilled =
      Number(processId) === process.pid || !isRunning(Number(processId));

    if (key && isKilled) {
      rmSync(path.join(cacheDirectory, key), {force: true});
      rmSync(path.join(cacheDirectory, name), {force: true});
    }
  }
};

/**
 * Copies the seed directory's cache for `key` to `file`, unless a marker says
 * its verdicts are unchecked.
 */
const seedCache = (seedDirectory, {file, key}) => {
  const seed = path.join(seedDirectory, key);

  try {
    const isUnchecked = readEntries(seedDirectory).some(
      ({name}) => runMarkerName.exec(name)?.[1] === key
    );

    if (isUnchecked || !statSync(seed, {throwIfNoEntry: false})?.isFile()) {
      return;
    }
  } catch {
    // No seed, such as where an unkeyed lint left a file at the directory's
    // path. This run's own cache is untouched and still sound.
    return;
  }

  try {
    copyFileSync(seed, file);
  } catch (error) {
    // Another run can remove the seed; a cold run is sound.
    rmSync(file, {force: true});
    console.error(`eslint-keyed-cache: not seeding: ${error.message}`);
  }
};

/**
 * This run's key, cache file and marker, after dropping the caches of other
 * keys and of killed runs and copying in the seed. Nothing when a marker for
 * this key still stands: its process id is live, but may since have passed from
 * a killed run to an unrelated process.
 */
const prepareCache = (cacheDirectory, seedDirectory) => {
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

  discardKilledRuns(cacheDirectory);

  const isHeld = readEntries(cacheDirectory).some(
    ({name}) => runMarkerName.exec(name)?.[1] === key
  );

  if (isHeld) {
    console.error(
      'eslint-keyed-cache: linting without a cache: another run has not checked it'
    );

    return undefined;
  }
  const marker = path.join(cacheDirectory, `${key}.${process.pid}.running`);
  mkdirSync(cacheDirectory, {recursive: true});
  writeFileSync(marker, '');
  const file = path.join(cacheDirectory, key);

  if (seedDirectory) seedCache(seedDirectory, {file, key});

  return {file, key, marker};
};

/**
 * Whether the inputs still hash to the run's key and none whose content counts
 * was written since the marker: otherwise its verdicts may come from other
 * sources, and an undone edit brings the key back.
 */
const areInputsUnchanged = ({key, marker}) => {
  try {
    // The marker's time, not the clock's: file times can lag `Date.now()`.
    const changedAfter = statSync(marker).mtimeMs;

    return hashInputs(process.cwd(), {changedAfter}) === key;
  } catch (error) {
    console.error(`eslint-keyed-cache: dropping the cache: ${error.message}`);

    return false;
  }
};

/**
 * Runs ESLint so that it ends when this process does, even by SIGKILL, which
 * lint-staged sends when another task fails.
 */
const runEslint = (eslintArguments) =>
  new Promise((resolve) => {
    const eslint = spawn('eslint', eslintArguments, {stdio: 'inherit'});
    // The watchdog's input closes when this process ends. A line read first
    // says ESLint already exited; end of input alone means kill it.
    const watchdog =
      eslint.pid &&
      spawn(
        'sh',
        ['-c', 'read -r _ || kill -9 "$1"', 'sh', String(eslint.pid)],
        {stdio: ['pipe', 'ignore', 'ignore']}
      );

    if (watchdog) {
      watchdog.on('error', () => {});
      watchdog.stdin.on('error', () => {});
    }

    const finish = (result) => {
      if (watchdog) watchdog.stdin.end('exited\n');
      resolve(result);
    };

    eslint.on('error', (error) => finish({error, status: null}));
    eslint.on('exit', (status) => finish({status}));
  });

const [cacheDirectory, ...otherArguments] = process.argv.slice(2);
const isSeeded = otherArguments[0] === '--seed-from';
const seedDirectory = isSeeded ? otherArguments[1] : undefined;
const eslintArguments = otherArguments.slice(isSeeded ? 2 : 0);

if (!cacheDirectory) {
  console.error('eslint-keyed-cache: a cache directory is required');
  process.exit(2);
}

let cache;

try {
  cache = prepareCache(
    path.resolve(cacheDirectory),
    seedDirectory && path.resolve(seedDirectory)
  );
} catch (error) {
  // Without a trustworthy key, a cold run is the only sound one.
  console.error(`eslint-keyed-cache: linting without a cache: ${error.message}`);
}

const cacheArguments =
  cache ? ['--cache', '--cache-location', cache.file] : [];
const result = await runEslint([...cacheArguments, ...eslintArguments]);

if (cache) {
  const isReusable = result.status === 0 && areInputsUnchanged(cache);

  if (!isReusable) rmSync(cache.file, {force: true});
  rmSync(cache.marker, {force: true});
}

if (result.error) {
  console.error(`eslint-keyed-cache: ${result.error.message}`);
}
// Not `process.exit`, which could drop the line still going to the watchdog.
process.exitCode = result.status ?? 1;
