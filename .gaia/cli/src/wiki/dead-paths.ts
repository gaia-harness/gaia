/**
 * Scans `wiki/**` markdown files for backticked repo-relative paths that
 * reference files no longer present on disk. Detects rot like a wiki page
 * citing a hook script after that hook has been deleted or renamed. Also
 * flags any reference to sibling-monorepo paths
 * (`studio/`, `website/`); those reach outside the GAIA repo and never
 * resolve on a single-repo clone.
 *
 * Output: newline-separated `wiki/path:line  dead-path` entries. Exit 0
 * whatever the findings (non-zero on a bad flag or a failed scan); finding rot
 * is informational, not a failure.
 */
import {readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {TOOLING_PATHS} from '../tooling-paths.js';
import {loadPackages} from '../util/packages.js';
import {collectWikiMarkdown, isWikiScanExempt} from './util/markdown-corpus.js';

export const HELP_TEXT = `Usage: gaia wiki dead-paths [--json]

  Scan wiki/**/*.md for backticked repo-relative paths under .claude/, .gaia/,
  wiki/ and the registered package paths (apps/web/) that no longer exist on
  disk, plus any reference to
  sibling-monorepo paths (studio/, website/) which reach outside the GAIA
  tarball and never resolve on a single-repo clone. Excludes wiki/meta/**
  (audit reports that legitimately reference historical paths).
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

const HARNESS_PREFIXES = ['.claude/', '.gaia/', 'wiki/'] as const;

// A package registered at `.` has no directory prefix of its own to key on, so
// its top-level source directories stand in until it moves under its own path.
const ROOT_PACKAGE_PREFIXES = ['app/', 'test/'] as const;

/**
 * The repo-relative prefixes whose citations are checked: the harness
 * directories plus each registered package's path. Throws the `gaia-packages:`
 * message when the registry or a descriptor cannot be loaded, so a broken
 * registry never degrades the scan to a guessed layout.
 */
const trackedPrefixes = (repoRoot: string): readonly string[] => {
  const loaded = loadPackages(repoRoot);

  if (!loaded.ok) {
    throw new Error(loaded.message);
  }

  return [
    ...HARNESS_PREFIXES,
    ...loaded.packages.flatMap((entry) =>
      entry.path === '.' ? ROOT_PACKAGE_PREFIXES : [`${entry.path}/`]
    ),
  ];
};

/**
 * Sibling-monorepo segments that the maintainer's working tree contains
 * (`gaia/`, `studio/`, `website/` are siblings) but the GAIA tarball does
 * not. Any wiki citation containing one of these segments is dead on every
 * clone except the maintainer's. The pattern matches both bare prefixes
 * (`studio/foo.md`) and relative escapes (`../../../studio/foo.md`).
 */
const SIBLING_REPO_PATTERN = /(?:^|\/)(?:studio|website)\//;

/**
 * This scan's own exemption, on top of the shared one it takes from
 * `util/markdown-corpus.js`.
 *
 * `wiki/.state.json` has no counterpart in the shared exemption and none in
 * `.claude/rules/wiki-style.md`. It is a defensive non-markdown entry the
 * markdown corpus can never yield, so neither promoting it to the shared
 * exemption nor deleting it here follows from anything the shared one says.
 * Matched by prefix.
 *
 * Exported for the help-text drift guard in the tests, which reads it beside
 * the shared exemption to reconstruct what this scan actually skips.
 */
export const LOCAL_EXEMPT_PREFIX = 'wiki/.state.json';

/**
 * Repo-relative prefixes that resolve to gitignored runtime artifacts. Wiki
 * references to these paths describe shapes, not files we expect to exist.
 */
const RUNTIME_PREFIXES = ['.gaia/local/'] as const;

/**
 * Exact repo-relative paths that are adopter-owned and legitimately absent
 * on a checkout that hasn't opted in: `.gaia/project.json` is written by
 * `/gaia-init` and `/setup-gaia`, not shipped by GAIA itself, so a checkout that has not opted in lacks it.
 * `.gaia/update-decisions.json` is the decision log `/update-gaia` writes, so a
 * checkout that has never recorded an update decision lacks it too.
 * `.gaia/value-sets.json` is the duplicate value-set check's optional
 * exclusion config, which an adopter writes and commits and GAIA never ships.
 * `.gaia/flow-runners.json` is the optional flow runner registry, likewise the
 * adopter's to write; GAIA's own copy is release-excluded.
 *
 * `release/runtime-deps-shipped.ts` derives its own scan set from this one, adding
 * `manifest.ts`'s git-tracked sentinels, which are present on disk here and so
 * must NOT be exempted from this scan. A new runtime-created sentinel belongs
 * here only; a git-tracked one belongs only in `manifest.ts`.
 */
export const ADOPTER_OWNED_SENTINELS: ReadonlySet<string> = new Set([
  '.gaia/flow-runners.json',
  '.gaia/project.json',
  '.gaia/update-decisions.json',
  '.gaia/value-sets.json',
]);

/**
 * Machine-local, gitignored files written per machine and never committed,
 * whoever writes them: Claude Code writes the settings file, and the env
 * bootstrap copies `apps/web/.env` from its tracked example. A fresh clone or
 * scaffold lacks them until that step runs, so a citation is not rot.
 */
const MACHINE_LOCAL_PATHS: ReadonlySet<string> = new Set([
  '.claude/settings.local.json',
  'apps/web/.env',
]);

/**
 * Files that ship only so a new project can use them once: `gaia init finalize`
 * deletes the `/gaia-init` skill. `release/manifest.ts` leaves them out of the
 * manifest, because an entry would bring them back: the path is in no earlier
 * release, so `/update-gaia` would read it as a new file and add it to every
 * initialized project. The statusline takes that file to mean init is still
 * running, and would hide every nudge for good.
 */
export const SCAFFOLD_ONLY_PATHS: ReadonlySet<string> = new Set([
  '.claude/skills/gaia-init/SKILL.md',
]);

/**
 * Shipped files an adopter tree lacks on purpose, which the GAIA source repo
 * still has, so a citation of one reads as rot only after install. Besides the
 * scaffold-only files, `.claude/gaia-fitness.json` is optional and
 * release-excluded.
 */
const ABSENT_BY_DESIGN_PATHS: ReadonlySet<string> = new Set([
  ...SCAFFOLD_ONLY_PATHS,
  '.claude/gaia-fitness.json',
]);

const PATH_TOKEN_PATTERN = /`([^`\n]+)`/g;

/**
 * Placeholder markers in wiki examples: `<name>`, `${VAR}`, `*.ts`, and
 * convention-marker runs like `SPEC-NNN.md` / `XXX-XXX`.
 */
const PLACEHOLDER_PATTERN = /[<>*${}]|N{3,}|X{3,}/;

/**
 * Decision-record bullets explicitly documenting that a path was removed or
 * renamed. Decision pages legitimately reference paths that no longer exist;
 * the bullet itself is the explanation. Match the canonical bullet form:
 *
 *   - **Removed** `path/that/was/removed.ts`
 *   - **Deleted** `...`
 *   - **Renamed** `...`
 *   - **Migrated** `...`
 *   - **Replaced** `...`
 */
const HISTORICAL_BULLET_PATTERN =
  /^\s*-\s+\*\*(?:Removed|Deleted|Renamed|Migrated|Replaced)\*\*/i;

type DeadRef = {
  filePath: string;
  line: number;
  path: string;
};

type RunOptions = {
  cwd?: string;
};

/** Every finding this scan reports, from one walk of the wiki corpus. */
type WikiPathScan = {
  dead: readonly DeadRef[];
};

const isTrackedPath = (token: string, prefixes: readonly string[]): boolean => {
  if (PLACEHOLDER_PATTERN.test(token)) return false;
  if (!token.includes('/')) return false;
  if (!/\.[a-z0-9]{1,8}$/i.test(token)) return false;
  if (ADOPTER_OWNED_SENTINELS.has(token)) return false;
  if (MACHINE_LOCAL_PATHS.has(token)) return false;
  if (ABSENT_BY_DESIGN_PATHS.has(token)) return false;
  if (TOOLING_PATHS.has(token)) return false;
  if (RUNTIME_PREFIXES.some((prefix) => token.startsWith(prefix))) return false;
  if (SIBLING_REPO_PATTERN.test(token)) return true;

  return prefixes.some((prefix) => token.startsWith(prefix));
};

// `HELP_TEXT` restates the markdown members of these two in prose. Nothing in
// the language couples the two, so a test asserts it in both directions.
const shouldSkipFile = (relPath: string): boolean =>
  isWikiScanExempt(relPath) || relPath.startsWith(LOCAL_EXEMPT_PREFIX);

const pathExists = (root: string, candidate: string): boolean => {
  try {
    statSync(path.join(root, candidate));

    return true;
  } catch {
    return false;
  }
};

// A tracked token is dead when it points outside this repo (sibling-monorepo
// segments never resolve on a single-repo clone) or when it simply doesn't
// exist on disk.
const isDeadToken = (cwd: string, token: string): boolean =>
  SIBLING_REPO_PATTERN.test(token) || !pathExists(cwd, token);

type FileContext = {
  cwd: string;
  filePath: string;
  prefixes: readonly string[];
};

const collectFindingsInLine = (
  ctx: FileContext,
  lineNumber: number,
  line: string
): WikiPathScan => {
  // A historical bullet's citations are the explanation, not rot, so this
  // scan never collects them.
  if (HISTORICAL_BULLET_PATTERN.test(line)) return {dead: []};

  const dead = [...line.matchAll(PATH_TOKEN_PATTERN)].flatMap((match) => {
    const token = match[1];

    return (
        token !== undefined &&
          isTrackedPath(token, ctx.prefixes) &&
          isDeadToken(ctx.cwd, token)
      ) ?
        [{filePath: ctx.filePath, line: lineNumber, path: token}]
      : [];
  });

  return {dead};
};

const collectFindingsInFile = (ctx: FileContext): WikiPathScan => {
  const content = readFileSync(path.join(ctx.cwd, ctx.filePath), 'utf8');
  const lines = content.split('\n');
  const perLine = lines.map((line, index) =>
    collectFindingsInLine(ctx, index + 1, line)
  );

  return {
    dead: perLine.flatMap((found) => found.dead),
  };
};

export const scanWikiPaths = (cwd: string): WikiPathScan => {
  const prefixes = trackedPrefixes(cwd);
  const perFile = collectWikiMarkdown(cwd)
    .filter((filePath) => !shouldSkipFile(filePath))
    .map((filePath) => collectFindingsInFile({cwd, filePath, prefixes}));

  return {
    dead: perFile.flatMap((found) => found.dead),
  };
};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  let json = false;

  for (const token of argv) {
    if (HELP_TOKENS.has(token)) {
      process.stdout.write(HELP_TEXT);

      return EXIT_CODES.OK;
    }

    if (token === '--json') {
      json = true;
    } else {
      structuredError({
        code: 'invalid_arguments',
        message: `unknown flag: ${token}`,
        subcommand: 'wiki dead-paths',
      });

      return EXIT_CODES.UNKNOWN_SUBCOMMAND;
    }
  }

  try {
    const cwd = options.cwd ?? process.cwd();
    const {dead} = scanWikiPaths(cwd);

    if (json) {
      process.stdout.write(`${JSON.stringify({dead}, null, 2)}\n`);

      return EXIT_CODES.OK;
    }

    const lines = dead.map((ref) => `${ref.filePath}:${ref.line}  ${ref.path}`);

    if (lines.length === 0) return EXIT_CODES.OK;

    process.stdout.write(`${lines.join('\n')}\n`);

    return EXIT_CODES.OK;
  } catch (error) {
    structuredError({
      code: 'dead_paths_failed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'wiki dead-paths',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }
};
