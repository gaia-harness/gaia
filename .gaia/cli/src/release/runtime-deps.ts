/**
 * `gaia-maintainer release runtime-deps` handler.
 *
 * Catches runtime references in shipped scripts to paths that do not ship,
 * including forms the bundle-time scrub's `excluded-refs` check misses, such
 * as a path behind a `$VAR/` prefix. Lexical scrubbing strips
 * marker-delimited prose, but a hook that spawns `bash .gaia/scripts/foo.sh` keeps working in the maintainer's
 * tree and silently breaks on adopter clones if `.gaia/scripts/` is
 * release-excluded.
 *
 * Walks shipped shell scripts under `.gaia/statusline/`,
 * `.gaia/cli/templates/`, `.gaia/scripts/`, `.claude/hooks/`,
 * `.github/actions/`, and `.github/audit/` (recursing into nested
 * directories) and extracts their repo-relative path constants.
 *
 * The scan surface depends on the mode. A bare run walks the repo root, which
 * also holds release-excluded scripts, so it scans only the files carrying a
 * manifest entry; that is what makes it agree with the authoritative
 * `--staging` run. A `--staging` run scans every script in the extracted
 * tarball unfiltered, because the tarball is the ground truth for what shipped.
 *
 * Each extracted path constant is verified to be either:
 *
 *   - present in `.gaia/manifest.json` (a shipped file), or
 *   - an adopter-owned sentinel (`ADOPTER_OWNED_SENTINELS` in
 *     `runtime-deps-shipped.ts`), or
 *   - a scaffold-only file (`SCAFFOLD_ONLY_PATHS` in `../wiki/dead-paths.ts`), or
 *   - a runtime-allocated path on adopter machines (under
 *     `.gaia/local/`,
 *     `.claude/worktrees/`, `.claude/agent-memory/`, `.claude/audit/`), or
 *   - a bare directory with a manifest entry beneath it, or
 *   - an exact `PROSE_PATH_ALLOWLIST` token.
 *
 * Anything else is a runtime-dependency leak.
 *
 * Read-only. No writes anywhere.
 *
 * Exit codes:
 *   0: no leaks
 *   1: leaks detected, missing inputs, bad flags
 *   2: unexpected (manifest load failure, script walk failure)
 */
import {readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {takeValue} from '../util/argv.js';
import {collectTreeFiles} from '../util/tree-walk.js';
import {stripMarkerBlocks} from './marker-strip.js';
import {extractPathRefs} from './runtime-deps-extract.js';
import {computeShippedDirs, isShippedPath} from './runtime-deps-shipped.js';
import {SCAN_GLOBS} from './scan-globs.js';

const HELP_TEXT = `Usage: gaia-maintainer release runtime-deps [--staging <dir>] [--manifest <path>] [--json]

  Scan shipped shell scripts for runtime path references that resolve to
  release-excluded files.

  Flags:
    --staging <dir>   Scan inside <dir> instead of process.cwd(). Used
                      from release.yml to scan the post-scrub staging tree.
    --manifest <path> Manifest file to verify against (default:
                      .gaia/manifest.json under the staging or repo root).
    --json            Emit a structured JSON report on stdout.

  Exit codes:
    0  no leaks
    1  leaks detected, missing inputs, bad flags
    2  unexpected (manifest load failure, script walk failure)
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);
const UNEXPECTED_EXIT = 2;

const SHELL_EXTENSIONS: ReadonlySet<string> = new Set(['.sh']);

const walkScripts = (root: string): string[] => {
  const out: string[] = [];

  for (const sub of SCAN_GLOBS) {
    const absolute = path.join(root, sub);
    let exists = true;

    // `collectTreeFiles` throws on a root that does not exist, and a scan glob
    // legitimately misses: `--staging` points at a scrubbed tarball whose
    // release-excluded directories are gone.
    try {
      statSync(absolute);
    } catch {
      exists = false;
    }

    if (exists) {
      out.push(
        ...collectTreeFiles(absolute, SHELL_EXTENSIONS).map((relativePath) =>
          path.posix.join(sub, relativePath)
        )
      );
    }
  }

  return out;
};

const loadManifest = (manifestPath: string): ReadonlySet<string> => {
  const raw = readFileSync(manifestPath, 'utf8');
  const parsed = JSON.parse(raw) as {files?: Record<string, unknown>};

  if (parsed.files === undefined) {
    throw new Error(`manifest at ${manifestPath} has no "files" field`);
  }

  return new Set(Object.keys(parsed.files));
};

// Flags

type FlagParseFailure = {message: string; ok: false};

type FlagParseResult = FlagParseFailure | FlagParseSuccess;
type FlagParseSuccess = {flags: Flags; ok: true};
type Flags = {
  json: boolean;
  manifestPath: string | undefined;
  stagingDir: string | undefined;
};

const parseFlags = (argv: readonly string[]): FlagParseResult => {
  let json = false;
  let manifestPath: string | undefined;
  let stagingDir: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];

    if (token === '--staging') {
      const taken = takeValue(argv, index + 1, '--staging');

      if (!taken.ok) return taken;
      stagingDir = taken.value;
      index += 1;
    } else if (token === '--manifest') {
      const taken = takeValue(argv, index + 1, '--manifest');

      if (!taken.ok) return taken;
      manifestPath = taken.value;
      index += 1;
    } else if (token === '--json') {
      json = true;
    } else {
      return {message: `unknown flag: ${token}`, ok: false};
    }
  }

  return {flags: {json, manifestPath, stagingDir}, ok: true};
};

// Run

type Leak = {
  file: string;
  line: number;
  path: string;
};

type Report = {
  leaks: readonly Leak[];
  /**
   * What `scanned_files` covers, so a machine consumer can tell the two modes
   * apart. `manifest-backed` is bare mode's manifest-filtered subset;
   * `tarball` is every script in the `--staging` tree. The human-readable
   * header states the same thing in prose, which JSON consumers cannot read.
   */
  scan_scope: 'manifest-backed' | 'tarball';
  scanned_files: readonly string[];
};

type RunOptions = {
  cwd?: string;
};

const renderReport = (report: Report, jsonMode: boolean): string => {
  if (jsonMode) return `${JSON.stringify(report, null, 2)}\n`;

  // Name the scope in bare mode. A clean bare result covers only the scripts
  // the manifest already answers for, so a shipped script added before its
  // `/distribution-vet` answer lands is skipped rather than cleared. Saying
  // "scanned N script(s)" there would read as "all of them".
  //
  // Read off the report rather than taking the mode as a second boolean
  // parameter: the field already carries it, so there is one source of truth
  // and no pair of same-typed positional arguments to transpose.
  const scope =
    report.scan_scope === 'manifest-backed' ?
      'manifest-backed script(s) (bare mode; --staging is the authoritative scan)'
    : 'script(s)';
  const out: string[] = [
    `release runtime-deps: scanned ${report.scanned_files.length} ${scope}`,
  ];

  if (report.leaks.length > 0) {
    out.push('', `runtime-dependency leaks (${report.leaks.length}):`);

    for (const leak of report.leaks) {
      out.push(`  ${leak.file}:${leak.line}  ${leak.path}`);
    }
  } else {
    out.push('runtime-dependency leaks: none');
  }

  return `${out.join('\n')}\n`;
};

// Resolves a possibly-relative CLI path flag against `cwd`, or falls back to
// `fallback` when the flag is absent.
const resolvePathFlag = (
  cwd: string,
  fallback: string,
  flag: string | undefined
): string => {
  if (flag === undefined) return fallback;

  return path.isAbsolute(flag) ? flag : path.join(cwd, flag);
};

const tryVerifyRootExists = (root: string): boolean => {
  try {
    statSync(root);

    return true;
  } catch {
    return false;
  }
};

const tryLoadManifestOrReport = (
  manifestPath: string
): null | ReadonlySet<string> => {
  try {
    return loadManifest(manifestPath);
  } catch (error) {
    structuredError({
      code: 'manifest_load_failed',
      message: error instanceof Error ? error.message : String(error),
      path: manifestPath,
      subcommand: 'release runtime-deps',
    });

    return null;
  }
};

const tryWalkScriptsOrReport = (root: string): null | readonly string[] => {
  try {
    return walkScripts(root);
  } catch (error) {
    structuredError({
      code: 'walk_failed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'release runtime-deps',
    });

    return null;
  }
};

// Mirrors the scrub `**/*.sh` marker-strip transform in
// `.gaia/release-scrub.yml` (the source of truth): maintainer-only blocks
// wrapped in these markers never reach the release tarball.
const MAINTAINER_ONLY_START = '# gaia:maintainer-only:start';
const MAINTAINER_ONLY_END = '# gaia:maintainer-only:end';

// Scans every script's extracted path refs for leaks: a reference that is
// neither a self-reference nor a shipped/adopter-owned/runtime path.
const collectLeaks = (
  root: string,
  scriptFiles: readonly string[],
  manifest: ReadonlySet<string>
): Leak[] => {
  const leaks: Leak[] = [];
  const shippedDirs = computeShippedDirs(manifest);

  for (const scriptPath of scriptFiles) {
    const rawSource = readFileSync(path.join(root, scriptPath), 'utf8');
    // Strip maintainer-only blocks before extracting refs so a bare (no
    // --staging) run agrees with the authoritative post-scrub staging run.
    // A no-op on already-scrubbed staging files (no markers present); a
    // reference inside a maintainer-only block never ships, so it can
    // never be a real leak.
    const source = stripMarkerBlocks(
      rawSource,
      MAINTAINER_ONLY_START,
      MAINTAINER_ONLY_END
    ).output;
    const refs = extractPathRefs(scriptPath, source);

    for (const ref of refs) {
      // Self-reference: a script citing its own path is fine.
      const isLeak =
        ref.path !== scriptPath &&
        !isShippedPath(ref.path, manifest, shippedDirs);

      if (isLeak) {
        leaks.push({file: ref.filePath, line: ref.line, path: ref.path});
      }
    }
  }

  return leaks;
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
      subcommand: 'release runtime-deps',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const cwd = options.cwd ?? process.cwd();
  const root = resolvePathFlag(cwd, cwd, parsed.flags.stagingDir);

  if (!tryVerifyRootExists(root)) {
    structuredError({
      code: 'root_missing',
      message: `scan root not found: ${root}`,
      subcommand: 'release runtime-deps',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const manifestPath = resolvePathFlag(
    cwd,
    path.join(root, '.gaia', 'manifest.json'),
    parsed.flags.manifestPath
  );
  const manifest = tryLoadManifestOrReport(manifestPath);

  if (manifest === null) return UNEXPECTED_EXIT;

  const scriptFiles = tryWalkScriptsOrReport(root);

  if (scriptFiles === null) return UNEXPECTED_EXIT;

  // Bare mode's scan surface is the manifest; --staging's is the tarball it
  // was handed. See the module docblock for why the two differ. Filtering the
  // walk result here, rather than inside `walkScripts`, keeps the walk itself
  // mode-agnostic and shared.
  const isBareMode = parsed.flags.stagingDir === undefined;
  const scannedFiles =
    isBareMode ?
      scriptFiles.filter((scriptPath) => manifest.has(scriptPath))
    : scriptFiles;

  const leaks = collectLeaks(root, scannedFiles, manifest);
  const report: Report = {
    leaks,
    scan_scope: isBareMode ? 'manifest-backed' : 'tarball',
    scanned_files: scannedFiles,
  };
  process.stdout.write(renderReport(report, parsed.flags.json));

  return leaks.length > 0 ? EXIT_CODES.UNKNOWN_SUBCOMMAND : EXIT_CODES.OK;
};
