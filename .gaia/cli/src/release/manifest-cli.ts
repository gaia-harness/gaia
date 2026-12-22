/**
 * `gaia-maintainer release manifest` CLI: flag dispatch and the
 * emit/answer-gate path (`--ship`/`--withhold`/`--withdraw`/`--allow-undecided`,
 * `--out`/`--stdout`).
 *
 * Flag grammar (argv parsing, flag-combination validation, `--help` text)
 * lives in `manifest-cli-args.ts`. The `--check` report path (rendering +
 * `runCheck`) lives in `manifest-cli-check.ts`.
 *
 * Stdout summary reports file count and per-class breakdown on a plain
 * write.
 *
 * Refuses, in every output mode, to produce a manifest while any file that
 * would newly ship lacks an explicit answer; see `manifest-answers.ts`.
 */
import {accessSync, constants, readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {atomicWriteFileSync} from '../util/atomic-write.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {
  applyWithholds,
  parseExcludeCategories,
  validateAnswers,
} from './manifest-answers.js';
import type {AnswerError, WithholdAnswer} from './manifest-answers.js';
import {HELP_TEXT, HELP_TOKENS, parseFlags} from './manifest-cli-args.js';
import {
  readCommittedManifest,
  runCheck,
  UNEXPECTED_EXIT,
} from './manifest-cli-check.js';
import {computeMissing} from './manifest-drift.js';
import {
  buildManifest,
  resolveExcludePath,
  resolveManifestPath,
  serialize,
} from './manifest.js';
import type {BuildOptions, ManifestClass, ManifestShape} from './manifest.js';

type RunOptions = {
  cwd?: string;
  generatedAt?: string;
};

const tryBuildManifestOrReport = (
  cwd: string,
  options: BuildOptions
): ManifestShape | null => {
  try {
    return buildManifest(cwd, options);
  } catch (error) {
    structuredError({
      code: 'manifest_build_failed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'release manifest',
    });

    return null;
  }
};

/**
 * Everything the answer gate needs, read once, before any write.
 *
 * `missing` is an oracle this command itself mutates: writing a withhold into
 * `.gaia/release-exclude` shrinks it. Snapshotting it up front is what stops
 * an early boundary write from making the remaining accounting trivially
 * satisfiable.
 */
type ManifestSnapshot = {
  excludeText: string;
  expected: ManifestShape;
  missing: string[];
  repoRoot: string;
  /** Paths the committed manifest lists that the current build still ships. */
  shipped: string[];
};

const trySnapshotOrReport = (
  cwd: string,
  generatedAt: string | undefined
): ManifestSnapshot | null => {
  try {
    const repoRoot = resolveRepoRoot(cwd);
    const manifestPath = resolveManifestPath(repoRoot);
    const excludeText = readFileSync(resolveExcludePath(repoRoot), 'utf8');
    const expected = buildManifest(cwd, {excludeText, generatedAt, repoRoot});
    const committed = readCommittedManifest(manifestPath);

    if (committed.kind === 'invalid') {
      structuredError({
        code: 'manifest_parse_failed',
        message: committed.message,
        path: manifestPath,
        subcommand: 'release manifest',
      });

      return null;
    }

    // An absent manifest means nothing has been acknowledged: every classified
    // path is unanswered, so bootstrapping one from nothing needs the escape
    // hatch. That is correct and intended.
    const actual =
      committed.kind === 'absent' ?
        {files: {}, generated: '', version: expected.version}
      : committed.manifest;

    return {
      excludeText,
      expected,
      missing: computeMissing(expected, actual),
      repoRoot,
      shipped: Object.keys(actual.files).filter((candidate) =>
        Object.hasOwn(expected.files, candidate)
      ),
    };
  } catch (error) {
    // The `.gaia/release-exclude` read lives inside this try (not at the top
    // of `run`) so an absent or unreadable boundary file stays the exit-2
    // `manifest_build_failed` the CLI has always reported, rather than an
    // uncaught throw.
    structuredError({
      code: 'manifest_build_failed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'release manifest',
    });

    return null;
  }
};

const resolveOutputTarget = (
  cwd: string,
  repoRoot: string,
  outPath: string | undefined
): string => {
  if (outPath === undefined) {
    return path.join(repoRoot, '.gaia', 'manifest.json');
  }

  return path.isAbsolute(outPath) ? outPath : path.join(cwd, outPath);
};

const isDirectory = (candidate: string): boolean => {
  try {
    return statSync(candidate).isDirectory();
  } catch {
    return false;
  }
};

const isWritable = (directory: string): boolean => {
  try {
    accessSync(directory, constants.W_OK);

    return true;
  } catch {
    return false;
  }
};

/**
 * Why a manifest cannot be written to `target`, or undefined when it can. The
 * parent must be writable because the write renames a temporary file into it.
 */
const findTargetProblem = (
  target: string
): undefined | {code: string; message: string} => {
  const parent = path.dirname(target);

  if (!isDirectory(parent)) {
    return {
      code: 'output_dir_missing',
      message: `output directory does not exist or is not a directory: ${parent}`,
    };
  }

  if (isDirectory(target)) {
    return {
      code: 'output_is_directory',
      message: `output path is a directory, not a file: ${target}`,
    };
  }

  return isWritable(parent) ? undefined : (
      {
        code: 'output_dir_not_writable',
        message: `output directory is not writable: ${parent}`,
      }
    );
};

const tryWriteManifestOrReport = (
  target: string,
  serialized: string
): boolean => {
  try {
    atomicWriteFileSync(target, serialized);

    return true;
  } catch (error) {
    structuredError({
      code: 'manifest_write_failed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'release manifest',
    });

    return false;
  }
};

const tryWriteExcludeOrReport = (
  target: string,
  excludeText: string
): boolean => {
  try {
    atomicWriteFileSync(target, excludeText);

    return true;
  } catch (error) {
    structuredError({
      code: 'exclude_write_failed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'release manifest',
    });

    return false;
  }
};

/** Brief stdout summary: file count + per-class breakdown. */
const reportSummary = (
  manifest: ManifestShape,
  cwd: string,
  target: string
): void => {
  const counts: Record<ManifestClass, number> = {
    owned: 0,
    shared: 0,
    'wiki-owned': 0,
  };

  for (const manifestClass of Object.values(manifest.files)) {
    counts[manifestClass] += 1;
  }

  const total = Object.keys(manifest.files).length;
  process.stdout.write(
    `release manifest: wrote ${total} files (owned=${counts.owned}, shared=${counts.shared}, wiki-owned=${counts['wiki-owned']}) → ${path.relative(cwd, target) || target}\n`
  );
};

const reportAnswerErrors = (errors: readonly AnswerError[]): void => {
  for (const error of errors) {
    structuredError({
      code: error.code,
      message: error.message,
      paths: error.paths,
      subcommand: 'release manifest',
    });
  }
};

type EmitOptions = {
  cwd: string;
  generatedAt: string | undefined;
  snapshot: ManifestSnapshot;
  /** `undefined` means `--stdout`: the manifest goes to stdout, not to a file. */
  target: string | undefined;
  /** Withholds and withdraws alike: both are boundary lines. */
  withholds: readonly WithholdAnswer[];
};

/**
 * Steps after the gate has passed: apply the answers, then emit. The boundary
 * write happens in every output mode, because a withhold is an answer, not an
 * output: `--stdout` changes where the manifest goes, never whether the
 * boundary moves. The post-withhold manifest is built in memory first, so
 * neither file is touched until both are known-good.
 */
const applyAnswersAndEmit = (options: EmitOptions): number => {
  const {cwd, generatedAt, snapshot, target, withholds} = options;
  const {excludeText, expected, repoRoot} = snapshot;
  const hasWithholds = withholds.length > 0;
  const newExcludeText =
    hasWithholds ? applyWithholds(excludeText, withholds) : excludeText;
  const manifest =
    hasWithholds ?
      tryBuildManifestOrReport(cwd, {
        excludeText: newExcludeText,
        generatedAt,
        repoRoot,
      })
    : expected;

  if (manifest === null) return UNEXPECTED_EXIT;

  if (
    hasWithholds &&
    !tryWriteExcludeOrReport(resolveExcludePath(repoRoot), newExcludeText)
  ) {
    return UNEXPECTED_EXIT;
  }

  const serialized = serialize(manifest);

  if (target === undefined) {
    process.stdout.write(serialized);

    return EXIT_CODES.OK;
  }

  if (!tryWriteManifestOrReport(target, serialized)) return UNEXPECTED_EXIT;

  reportSummary(manifest, cwd, target);

  return EXIT_CODES.OK;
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
      subcommand: 'release manifest',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const cwd = options.cwd ?? process.cwd();
  const {
    allowUndecided,
    check,
    json,
    outPath,
    ships,
    stdout,
    withdraws,
    withholds,
  } = parsed.flags;

  if (check) return runCheck(cwd, options.generatedAt, json);

  const snapshot = trySnapshotOrReport(cwd, options.generatedAt);

  if (snapshot === null) return UNEXPECTED_EXIT;

  const errors = validateAnswers(
    {allowUndecided, ships, withdraws, withholds},
    snapshot,
    parseExcludeCategories(snapshot.excludeText)
  );

  // The gate sits on the PRODUCTION of manifest content, not on the write to
  // `.gaia/manifest.json`: `--stdout` and `--out` are emitting paths too, and
  // an unanswered file must not reach any of them. Nothing has been written at
  // this point, so both files stay byte-identical.
  if (errors.length > 0) {
    reportAnswerErrors(errors);

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const target =
    stdout ? undefined : resolveOutputTarget(cwd, snapshot.repoRoot, outPath);

  // Checked before either write, so a bad `--out` can't leave a withhold
  // banked in the boundary file with no manifest to match it.
  const targetProblem =
    target === undefined ? undefined : findTargetProblem(target);

  if (targetProblem !== undefined) {
    structuredError({...targetProblem, subcommand: 'release manifest'});

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  return applyAnswersAndEmit({
    cwd,
    generatedAt: options.generatedAt,
    snapshot,
    target,
    withholds: [...withholds, ...withdraws],
  });
};
