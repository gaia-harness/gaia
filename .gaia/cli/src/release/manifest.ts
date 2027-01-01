/**
 * Classifier, exclude-pattern parsing, and manifest build for
 * `gaia-maintainer release manifest`. The drift engine is `manifest-drift.ts`.
 *
 * Walks `git ls-files`, subtracts paths matched by `.gaia/release-exclude`,
 * adopter-owned sentinels, scaffold-only files and generated package settings,
 * classifies each remaining path, and returns a deterministic (alphabetically
 * sorted) manifest shape.
 *
 * The CLI that consumes the pieces here lives in `manifest-cli.ts` and its
 * siblings `manifest-cli-args.ts` and `manifest-cli-check.ts`.
 */
import {z} from 'zod';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {USAGE_MOD_FOLDER} from '../packages/usage-copy.js';
import {escapeRegExp} from '../util/escape-regexp.js';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {SCAFFOLD_ONLY_PATHS} from '../wiki/dead-paths.js';
import {hasRejectedExcludeMetacharacter} from './manifest-answers.js';
import {scanRegionDeclarations} from './region-scan.js';

// Root governance files (CHANGELOG.md, CODE_OF_CONDUCT.md, CONTRIBUTING.md,
// LICENSE, README.md, SUPPORTERS.md) and `.github/CODEOWNERS` are handled by
// `.gaia/release-exclude` category 11 (maintainer-only project governance) and
// never reach this classifier. Don't add them to the sets below. /gaia-init
// writes a fresh CODEOWNERS for the adopter, so GAIA's must not ship.
//
// Canonical source of the git-tracked adopter-owned sentinels. `release
// runtime-deps` imports this set and adds the runtime-created sentinels, which
// `wiki/dead-paths.ts` owns. Keeping one shared base prevents the two
// allowlists silently drifting apart.
export const ADOPTER_OWNED_SENTINELS: ReadonlySet<string> = new Set([
  // The project finding-class vocabulary ships empty and is the adopter's to
  // fill, so /update-gaia must never merge or overwrite it.
  '.gaia/finding-classes.json',
  '.gaia/manifest.json',
  // The package registry is adopter-owned from first install: an adopter adds
  // a package by editing it, so /update-gaia must never merge or overwrite it.
  '.gaia/packages.json',
  '.gaia/VERSION',
  // The record of the local build a project was synced from: adopter-owned,
  // and never present in GAIA's own tree.
  '.gaia/VERSION-dev',
  // The project's resolved dependencies and its position in its own history.
  // A new project starts from the shipped copies; from then on a merge would
  // put GAIA's dependency graph or GAIA's commit ids into it.
  'pnpm-lock.yaml',
  'wiki/.state.json',
]);

// `package.json` and `pnpm-workspace.yaml` are `shared` but special-cased out
// of the generic /update-gaia walk: both are field-aware merged (package.json
// at JSON-key granularity, pnpm-workspace.yaml at YAML-key / map-entry
// granularity) so adopter drift never forces a full-file conflict patch.
//
// A registered package's own `package.json`, descriptor, settings overlay, and
// CLAUDE.md are `shared` for the same reason the root ones are. The frontend
// package is the only one GAIA ships; an adopter-added package is the
// adopter's own and never reaches this classifier.
//
// The frontend's token values (`app/styles/theme.css`) and shadcn config
// (`components.json`) are `shared` because an adopter edits them to rebrand
// and to add ui components, so /update-gaia merges; `ui/<name>.tsx` stay `owned`.
// The audit's path classes are `shared` because adopters tune their globs.
const SHARED = new Set([
  '.claude/rules/typescript.md',
  '.claude/settings.json',
  '.gaia/audit/path-classes.json',
  '.github/FUNDING.yml',
  'apps/web/.claude/settings.overlay.json',
  'apps/web/app/styles/theme.css',
  'apps/web/CLAUDE.md',
  'apps/web/components.json',
  'apps/web/gaia.package.json',
  'apps/web/package.json',
  'CLAUDE.md',
  'package.json',
  'pnpm-workspace.yaml',
  'wiki/index.md',
]);

const SHARED_PREFIXES = ['.github/workflows/'];

const WIKI_OWNED_PREFIXES = [
  'wiki/components/',
  'wiki/concepts/',
  'wiki/decisions/',
  'wiki/dependencies/',
  'wiki/flows/',
  'wiki/modules/',
  'wiki/sources/',
];

const WIKI_OWNED_EXACT = new Set(['wiki/overview.md', 'wiki/README.md']);

const MANIFEST_CLASSES = ['owned', 'shared', 'wiki-owned'] as const;

export type ManifestClass = (typeof MANIFEST_CLASSES)[number];

/**
 * Trimmed, non-blank, non-comment lines from a `.gaia/release-exclude` body.
 * The shared primitive behind both the exclude-pattern compiler here and the
 * scrub `wikilink-to-excluded` slug derivation; one parser keeps the two from
 * drifting on comment / blank-line handling.
 */
export const parseExcludeLines = (text: string): string[] =>
  text.split('\n').flatMap((line) => {
    const trimmed = line.trim();

    if (trimmed.length === 0 || trimmed.startsWith('#')) return [];

    return [trimmed];
  });

/**
 * Validate the RAW `.gaia/release-exclude` text, before `parseExcludeLines`
 * trims it. Every non-comment line must be a bare literal path: no glob or
 * regex metacharacter (the same set `manifest-answers.ts` rejects for a
 * `--withhold` path, via `hasRejectedExcludeMetacharacter`) and no leading or
 * trailing whitespace. The shell staging pipeline and the distribution bats
 * suite both treat every line as a literal path; a glob-shaped or indented
 * entry would make this TS parser silently omit a still-shipping file from
 * the manifest, so this throws loudly instead of building a manifest the
 * other parsers disagree with.
 */
export const validateExcludeText = (text: string): void => {
  const offenders = text.split('\n').filter((line) => {
    // A CRLF checkout leaves a trailing `\r` on every line after the `\n`
    // split; that is a line-ending artifact, not indentation, so it's
    // stripped before the whitespace comparison. `parseExcludeLines`
    // tolerates it via `trim()`; this raw-text validator must match.
    const normalized = line.replace(/\r$/, '');
    const trimmed = normalized.trim();

    if (trimmed.length === 0 || trimmed.startsWith('#')) return false;

    return normalized !== trimmed || hasRejectedExcludeMetacharacter(trimmed);
  });

  if (offenders.length > 0) {
    throw new Error(
      `.gaia/release-exclude entries must be literal paths (no glob/regex metacharacters, no indentation); offending line(s): ${offenders
        .map((line) => JSON.stringify(line))
        .join(', ')}`
    );
  }
};

/**
 * The compiled anchored-regex STRINGS for a `.gaia/release-exclude` body, one
 * per non-comment/non-blank line: `^<escaped>(/|$)`. This is the single source
 * of the escape + anchor transform; both the `RegExp[]` form below and the
 * subcommand's stdout derive from it, so the CLI never carries a second compiler.
 *
 * Emitted from the string form, NOT `RegExp.prototype.source`: `.source` escapes
 * `/` to `\/` and renders the empty pattern as `(?:)`, which would diverge from
 * the shell `awk | sed | awk` text on every slash-bearing line.
 *
 * `escapeRegExp` escapes every metacharacter, `*` included, because
 * `.gaia/release-exclude` entries are literal paths matched the same way by the
 * shell staging pipeline (`release.yml`) and the distribution bats suite; a
 * compiler that rewrote `*` into a glob, or left `[](){}^$|` unescaped, would
 * silently disagree with both of them (or crash on a bracketed path). See
 * `validateExcludeText` below, which is the loud-rejection half of the same
 * fix: this escaping is defense-in-depth for any direct caller.
 */
const compileExcludeRegexStrings = (text: string): string[] =>
  parseExcludeLines(text).map((line) => `^${escapeRegExp(line)}(/|$)`);

/**
 * The exact bytes `release exclude-regex` writes to stdout: each compiled
 * pattern on its own line with a trailing newline, byte-identical to the
 * retired `awk | sed | awk` pipeline. The empty exclude list yields the EMPTY
 * string (zero bytes), never a lone newline, so a shell `[ -s ]` check stays a
 * faithful "exclude nothing" signal.
 */
export const renderExcludeRegex = (text: string): string =>
  compileExcludeRegexStrings(text)
    .map((pattern) => `${pattern}\n`)
    .join('');

export const parseExcludePatterns = (text: string): RegExp[] =>
  compileExcludeRegexStrings(text).map((source) => new RegExp(source));

// A package's `.claude/settings.json` is generated from the root settings plus
// the package's overlay (`gaia packages sync-settings`), so it has no class: a
// three-way merge of generated output is noise, and /update-gaia regenerates it
// after merging the root settings. It still ships (like `.gaia/manifest.json`)
// so a fresh scaffold starts with a drift-clean file. The root's own
// `.claude/settings.json` has no directory prefix and stays `shared`.
const GENERATED_PACKAGE_SETTINGS = /^.+\/\.claude\/settings\.json$/;

// The same command copies the root's usage mod into the package.
const isGeneratedUsageCopy = (relativePath: string): boolean =>
  relativePath.includes(`/${USAGE_MOD_FOLDER}/`);

export const classifyPath = (relativePath: string): ManifestClass | null => {
  if (ADOPTER_OWNED_SENTINELS.has(relativePath)) return null;
  if (SCAFFOLD_ONLY_PATHS.has(relativePath)) return null;
  if (GENERATED_PACKAGE_SETTINGS.test(relativePath)) return null;
  if (isGeneratedUsageCopy(relativePath)) return null;
  if (SHARED.has(relativePath)) return 'shared';
  if (SHARED_PREFIXES.some((prefix) => relativePath.startsWith(prefix)))
    return 'shared';
  if (WIKI_OWNED_EXACT.has(relativePath)) return 'wiki-owned';
  if (WIKI_OWNED_PREFIXES.some((prefix) => relativePath.startsWith(prefix)))
    return 'wiki-owned';

  return 'owned';
};

const ManifestClassSchema = z.literal(MANIFEST_CLASSES);

const RegionRegenerateSchema = z.object({
  args: z.array(z.string()),
  interpreter: z.string().min(1),
  operand: z.string().min(1),
});

const RegionDeclarationSchema = z.object({
  endMarker: z.string().min(1),
  id: z.string().min(1),
  // `.min(1)` on the element, matching every sibling field: an empty declared
  // path resolves to the repository root at every downstream use site, which
  // turns the regeneration runner's snapshot scope into a recursive walk of
  // the whole tree.
  paths: z.array(z.string().min(1)),
  regenerate: RegionRegenerateSchema,
  startMarker: z.string().min(1),
});

/**
 * Runtime shape of `.gaia/manifest.json`. The committed manifest is
 * untrusted input (hand-edits, merge conflicts, a stale schema), so
 * `--check` validates it against this schema before diffing rather than
 * blindly casting `as ManifestShape`.
 *
 * `regions` is additive and optional: a manifest predating the generated-
 * region mechanism has no such key and must still parse and validate clean.
 */
export const ManifestSchema = z.object({
  files: z.record(z.string(), ManifestClassSchema),
  generated: z.string(),
  regions: z.array(RegionDeclarationSchema).optional(),
  version: z.string(),
});

export type BuildOptions = {
  /**
   * Override `.gaia/release-exclude`'s content instead of reading it from
   * disk. Lets `run()` compute the post-withhold manifest in memory, before
   * either the boundary file or the manifest is written.
   */
  excludeText?: string;
  /** Override the timestamp for deterministic tests / snapshots. */
  generatedAt?: string;
  /** Override repo root resolution; default is `git rev-parse --show-toplevel`. */
  repoRoot?: string;
};

export type ManifestShape = z.infer<typeof ManifestSchema>;

export const resolveExcludePath = (repoRoot: string): string =>
  path.resolve(repoRoot, '.gaia/release-exclude');

export const resolveManifestPath = (repoRoot: string): string =>
  path.resolve(repoRoot, '.gaia/manifest.json');

/**
 * The tracked file set, spelled to match the `ls-files -z` that
 * `.github/workflows/release.yml` stages the tarball from, so neither reader
 * classifies a path git rewrote on the way out.
 *
 * A C-quoted path names no file on disk, and an exclude pattern compiled from
 * the literal path can never match one, so the file would be recorded as
 * shipping whatever the maintainer answered. `gitZArgs` states why its flags
 * prevent that.
 */
export const listGitFiles = (cwd: string): string[] =>
  splitZStream(
    execFileSync('git', gitZArgs('ls-files'), {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  );

const assertNoLocalBuildRecordTracked = (tracked: readonly string[]): void => {
  if (tracked.includes('.gaia/VERSION-dev')) {
    throw new Error(
      '.gaia/VERSION-dev is tracked: it records a local build in an adopter project, so the GAIA source must never track it (the release tarball is staged from tracked files)'
    );
  }
};

export const buildManifest = (
  cwd: string,
  options: BuildOptions = {}
): ManifestShape => {
  const repoRoot = options.repoRoot ?? resolveRepoRoot(cwd);
  const versionPath = path.resolve(repoRoot, '.gaia/VERSION');
  const version = readFileSync(versionPath, 'utf8').trim();
  const excludeText =
    options.excludeText ?? readFileSync(resolveExcludePath(repoRoot), 'utf8');
  validateExcludeText(excludeText);
  const excludePatterns = parseExcludePatterns(excludeText);
  const isExcluded = (candidate: string): boolean =>
    excludePatterns.some((pattern) => pattern.test(candidate));

  const tracked = listGitFiles(repoRoot);
  assertNoLocalBuildRecordTracked(tracked);
  const entries: [string, ManifestClass][] = [];

  for (const relativePath of tracked) {
    if (!isExcluded(relativePath)) {
      const klass = classifyPath(relativePath);

      if (klass !== null) {
        entries.push([relativePath, klass]);
      }
    }
  }

  entries.sort(([a], [b]) => a.localeCompare(b));
  const files = Object.fromEntries(entries);
  const regions = scanRegionDeclarations(repoRoot, files);

  return {
    files,
    generated: options.generatedAt ?? new Date().toISOString(),
    regions,
    version,
  };
};

export const serialize = (manifest: ManifestShape): string =>
  `${JSON.stringify(manifest, null, 2)}\n`;
