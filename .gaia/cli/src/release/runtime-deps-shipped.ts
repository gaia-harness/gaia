/**
 * Which extracted path references resolve on an adopter's machine. See
 * `runtime-deps.ts`.
 */
import path from 'node:path';
import {
  ADOPTER_OWNED_SENTINELS as RUNTIME_CREATED_SENTINELS,
  SCAFFOLD_ONLY_PATHS,
} from '../wiki/dead-paths.js';
import {ADOPTER_OWNED_SENTINELS as GIT_TRACKED_SENTINELS} from './manifest.js';

/**
 * Sentinels that are valid paths on an adopter's machine but intentionally
 * absent from `.gaia/manifest.json` because adopters own them.
 *
 * The git-tracked subset is the single canonical set exported by
 * `manifest.ts` (`classifyPath` maps those to `null`); the runtime-created
 * subset (files an adopter or a skill writes, so absent from the manifest and
 * left alone by `/update-gaia`) is the set `wiki/dead-paths.ts` exports. Both
 * are spread here so a new sentinel is declared once, in its owner, and
 * reaches the extracted-staging scan.
 */
export const ADOPTER_OWNED_SENTINELS: ReadonlySet<string> = new Set([
  ...GIT_TRACKED_SENTINELS,
  ...RUNTIME_CREATED_SENTINELS,
]);

/**
 * Path prefixes that are runtime-allocated on the adopter side. Files
 * created at runtime under these directories are valid call targets even
 * though they aren't tracked in the manifest. Listed without trailing
 * slashes so that bare directory references (e.g. `.gaia/local/*` glob
 * matches that decay to `.gaia/local` after extraction) also pass.
 */
const RUNTIME_PREFIXES: readonly string[] = [
  '.gaia/local',
  '.claude/worktrees',
  '.claude/agent-memory',
  '.claude/audit',
];

/**
 * Every ancestor directory of every manifest entry, e.g. the entry
 * `.claude/hooks/wiki-session-start.sh` contributes `.claude/hooks` and
 * `.claude`. Computed once per run (not per candidate) and used by
 * `isShippedPath` to resolve bare directory tokens, the shape a `SCAN_GLOBS`
 * directory decays to when a script references it via a glob
 * (`.claude/hooks/*.sh`) rather than a specific file.
 */
export const computeShippedDirs = (
  manifest: ReadonlySet<string>
): ReadonlySet<string> => {
  const dirs = new Set<string>();

  for (const filePath of manifest) {
    let dir = path.dirname(filePath);

    // Stop at an already-recorded ancestor: recording a directory records its
    // whole ancestor chain in the same pass, so the rest is already present.
    while (dir !== '.' && !dirs.has(dir)) {
      dirs.add(dir);

      const parent = path.dirname(dir);

      // `path.dirname` is a fixed point at a filesystem root (`'/'` -> `'/'`),
      // so an absolute key never drains to `'.'`. Manifest keys are
      // repo-relative by construction, but `loadManifest` takes `Object.keys`
      // off unvalidated JSON, so bound the walk explicitly here rather than
      // spin forever on a corrupt manifest. This is the loop's termination
      // guarantee; the `dirs.has` test above it is only an optimization.
      if (parent === dir) break;

      dir = parent;
    }
  }

  return dirs;
};

export const isShippedPath = (
  candidate: string,
  manifest: ReadonlySet<string>,
  shippedDirs: ReadonlySet<string>
): boolean => {
  if (manifest.has(candidate)) return true;
  if (ADOPTER_OWNED_SENTINELS.has(candidate)) return true;
  if (SCAFFOLD_ONLY_PATHS.has(candidate)) return true;

  if (
    RUNTIME_PREFIXES.some(
      (prefix) => candidate === prefix || candidate.startsWith(`${prefix}/`)
    )
  ) {
    return true;
  }

  // A bare directory ships when at least one manifest entry lives beneath
  // it, that's the precise semantics of "this directory exists on an
  // adopter machine." A directory with zero manifest entries beneath it
  // (e.g. `.gaia/scripts/tests`, release-excluded; or `.gaia/cli/src`,
  // maintainer-only source never shipped) correctly still fails this check
  // and remains a leak.
  if (shippedDirs.has(candidate)) return true;

  return false;
};
