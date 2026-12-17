/**
 * `gaia-maintainer release bump [--auto]` handler.
 *
 * Step 2 of the maintainer release runbook. Scans conventional-commit
 * subjects (and bodies) since the last tag, classifies the highest
 * semver bump, and either reports the proposal or applies it to
 * `package.json`, `apps/web/package.json` and `.gaia/VERSION`.
 *
 * Bump rules; highest severity wins:
 *
 *   - `BREAKING CHANGE` in body, or `!` suffix on any type → major
 *   - `feat:` / `feat(...):`                               → minor
 *   - every other declared type except `wiki:`             → patch
 *   - `wiki:` and any undeclared type                      → no contribution
 *
 * The grammar and the type vocabulary come from
 * `util/conventional-commit.ts`; `TYPE_TO_BUMP` in `bump-classify.ts` is the
 * bump disposition over that vocabulary.
 *
 * Without `--auto` the command prints `vCURRENT -> vNEXT (bump)` and
 * exits 0 without writing. With `--auto` it writes the new version to
 * `package.json`, `apps/web/package.json` (kept at the root's version: the
 * app reads it through `npm_package_version`), and `.gaia/VERSION`, then
 * prints the new version on stdout.
 *
 * Major bumps are surfaced but never auto-applied: the CLI refuses
 * `--auto` for major with exit 1 and writes nothing, expecting the
 * maintainer-facing slash command to confirm before re-invoking.
 */
import type {SpawnSyncReturns} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {atomicWriteFileSync} from '../util/atomic-write.js';
import {defaultRunner} from '../util/run-process.js';
import type {CommandRunner} from '../util/run-process.js';
import {aggregateBump, applyBump} from './bump-classify.js';
import type {BumpKind, Commit} from './bump-classify.js';

const HELP_TEXT = `Usage: gaia-maintainer release bump [--auto]

  Compute the next semver bump from conventional-commit subjects since
  the last tag. Without --auto, prints the proposal. With --auto, writes
  package.json, apps/web/package.json and .gaia/VERSION.

  Exit codes:
    0  success
    1  user-correctable error (no commits, malformed package.json)
    2  unexpected (git failure)
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);
const UNEXPECTED_EXIT = 2;

export type {CommandRunner} from '../util/run-process.js';

export {defaultRunner};

type FlagParseFailure = {
  message: string;
  ok: false;
};

type FlagParseResult = FlagParseFailure | FlagParseSuccess;

type FlagParseSuccess = {
  flags: Flags;
  ok: true;
};

type Flags = {
  auto: boolean;
};

const parseFlags = (argv: readonly string[]): FlagParseResult => {
  let auto = false;

  for (const token of argv) {
    if (token === '--auto') {
      auto = true;
    } else {
      return {message: `unknown flag: ${token}`, ok: false};
    }
  }

  return {flags: {auto}, ok: true};
};

const expectSuccess = (
  result: SpawnSyncReturns<string>,
  command: string,
  args: readonly string[]
): string => {
  if (result.error !== undefined) {
    throw new Error(
      `${command} ${args.join(' ')} failed: ${result.error.message}`
    );
  }

  if ((result.status ?? -1) !== 0) {
    const stderr = result.stderr.trim();

    throw new Error(
      `${command} ${args.join(' ')} exited ${result.status ?? -1}: ${stderr}`
    );
  }

  return result.stdout;
};

type TryRunArgs = {
  args: readonly string[];
  command: string;
  cwd: string;
  runner: CommandRunner;
};

const tryRun = ({args, command, cwd, runner}: TryRunArgs): null | string => {
  const result = runner(command, args, {cwd});

  if (result.error !== undefined || (result.status ?? -1) !== 0) return null;

  return result.stdout;
};

const RECORD_SEPARATOR = '---END-COMMIT---';

export const collectCommits = (
  cwd: string,
  runner: CommandRunner,
  range: string
): Commit[] => {
  const out = expectSuccess(
    runner(
      'git',
      ['log', '--no-merges', `--format=%s%n%b%n${RECORD_SEPARATOR}`, range],
      {cwd}
    ),
    'git',
    ['log']
  );

  const commits: Commit[] = [];

  for (const chunk of out.split(RECORD_SEPARATOR)) {
    const trimmed = chunk.trim();

    if (trimmed !== '') {
      const lines = trimmed.split('\n');
      const subject = lines[0] ?? '';
      const body = lines.slice(1).join('\n');
      commits.push({body, subject});
    }
  }

  return commits;
};

const lastTag = (cwd: string, runner: CommandRunner): null | string => {
  const out = tryRun({
    args: ['describe', '--tags', '--abbrev=0'],
    command: 'git',
    cwd,
    runner,
  });

  if (out === null) return null;
  const trimmed = out.trim();

  if (trimmed.length === 0) return null;

  return trimmed;
};

type PackageJsonShape = {
  version?: unknown;
};

const readPackageJson = (
  cwd: string
): {path: string; raw: string; version: string} => {
  const target = path.join(cwd, 'package.json');

  if (!existsSync(target)) {
    throw new Error('package.json not found at repo root');
  }
  const raw = readFileSync(target, 'utf8');
  const parsed = JSON.parse(raw) as PackageJsonShape;

  if (typeof parsed.version !== 'string') {
    throw new TypeError('package.json has no string "version"');
  }

  return {path: target, raw, version: parsed.version};
};

const writePackageJsonVersion = (
  packagePath: string,
  raw: string,
  newVersion: string
): void => {
  // Use a regex replace bounded to the first "version" key to preserve
  // overall formatting (sibling key order, indentation, trailing newline).
  const replaced = raw.replace(
    /"version"\s*:\s*"[^"]+"/u,
    `"version": "${newVersion}"`
  );

  if (replaced === raw) {
    throw new Error('failed to rewrite "version" field in package.json');
  }
  atomicWriteFileSync(packagePath, replaced);
};

// Packages whose `package.json` carries the same version as the root. The
// frontend app reads `npm_package_version` (env.server.ts), and a bats case
// fails the release PR when the two drift, so the bump writes both.
const PACKAGE_VERSION_FILES: readonly string[] = ['apps/web/package.json'];

const writePackageVersions = (cwd: string, newVersion: string): void => {
  for (const relative of PACKAGE_VERSION_FILES) {
    const target = path.join(cwd, relative);

    if (existsSync(target)) {
      writePackageJsonVersion(target, readFileSync(target, 'utf8'), newVersion);
    }
  }
};

const writeVersionFile = (cwd: string, newVersion: string): void => {
  const target = path.join(cwd, '.gaia', 'VERSION');

  if (!existsSync(target)) return;
  // Preserve trailing newline if originally present.
  const original = readFileSync(target, 'utf8');
  const trailing = original.endsWith('\n') ? '\n' : '';
  atomicWriteFileSync(target, `${newVersion}${trailing}`);
};

type RunOptions = {
  cwd?: string;
  runner?: CommandRunner;
};

// Each `tryX` helper below owns one step's try/catch and structured-error
// reporting, so `run` reads as a flat sequence of "did this step succeed?"
// checks instead of nested try/catch blocks.

const tryReadPackageJsonOrReport = (
  cwd: string
): null | ReturnType<typeof readPackageJson> => {
  try {
    return readPackageJson(cwd);
  } catch (error) {
    structuredError({
      code: 'package_json_invalid',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'release bump',
    });

    return null;
  }
};

const tryCollectCommitsOrReport = (
  cwd: string,
  runner: CommandRunner,
  range: string
): Commit[] | null => {
  try {
    return collectCommits(cwd, runner, range);
  } catch (error) {
    process.stderr.write(
      `bump: ${error instanceof Error ? error.message : String(error)}\n`
    );

    return null;
  }
};

const tryApplyBumpOrReport = (
  version: string,
  kind: BumpKind
): null | string => {
  try {
    return applyBump(version, kind);
  } catch (error) {
    structuredError({
      code: 'invalid_version',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'release bump',
    });

    return null;
  }
};

const tryWriteVersionOrReport = (
  pkg: ReturnType<typeof readPackageJson>,
  cwd: string,
  nextVersion: string
): boolean => {
  try {
    writePackageJsonVersion(pkg.path, pkg.raw, nextVersion);
    writePackageVersions(cwd, nextVersion);
    writeVersionFile(cwd, nextVersion);

    return true;
  } catch (error) {
    structuredError({
      code: 'version_write_failed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'release bump',
    });

    return false;
  }
};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const [firstArgument] = argv;

  if (firstArgument !== undefined && HELP_TOKENS.has(firstArgument)) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const parsed = parseFlags(argv);

  if (!parsed.ok) {
    structuredError({
      code: 'invalid_arguments',
      message: parsed.message,
      subcommand: 'release bump',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const cwd = options.cwd ?? process.cwd();
  const runner = options.runner ?? defaultRunner;

  const pkg = tryReadPackageJsonOrReport(cwd);

  if (pkg === null) return EXIT_CODES.UNKNOWN_SUBCOMMAND;

  const tag = lastTag(cwd, runner);
  const range = tag === null ? 'HEAD' : `${tag}..HEAD`;

  const commits = tryCollectCommitsOrReport(cwd, runner, range);

  if (commits === null) return UNEXPECTED_EXIT;

  if (commits.length === 0) {
    process.stderr.write('bump: no commits since last tag; nothing to bump\n');

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const kind = aggregateBump(commits);

  if (kind === null) {
    process.stderr.write(
      'bump: no conventional-commit prefixes found; cannot determine bump\n'
    );

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const nextVersion = tryApplyBumpOrReport(pkg.version, kind);

  if (nextVersion === null) return EXIT_CODES.UNKNOWN_SUBCOMMAND;

  if (!parsed.flags.auto) {
    process.stdout.write(`v${pkg.version} -> v${nextVersion} (${kind})\n`);

    return EXIT_CODES.OK;
  }

  if (kind === 'major') {
    // Per task contract: surface, but do not auto-apply major.
    process.stderr.write(
      `bump: major bump detected (v${pkg.version} -> v${nextVersion}); refusing --auto without explicit confirmation\n`
    );

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  if (!tryWriteVersionOrReport(pkg, cwd, nextVersion)) return UNEXPECTED_EXIT;

  process.stdout.write(`${nextVersion}\n`);

  return EXIT_CODES.OK;
};
