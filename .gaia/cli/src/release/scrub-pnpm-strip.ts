import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {atomicWriteFileSync} from '../util/atomic-write.js';
import type {
  PnpmMemberStripInput,
  PnpmMemberStripOutcome,
  PnpmStripRefusal,
} from './pnpm-member-strip-types.js';
import {checkStrippedPair} from './pnpm-member-strip.js';
import type {PnpmMemberStripTransform} from './scrub-config.js';

// pnpm member strip

export type PnpmMemberStripper = (
  input: PnpmMemberStripInput
) => PnpmMemberStripOutcome;

export type PnpmMemberStripRefusal = {
  detail: string;
  file: string;
  token: PnpmStripRefusal;
};

export type PnpmMemberStripResult = {
  filesTouched: readonly string[];
  importersRemoved: number;
  packagesRemoved: number;
  refusal: null | PnpmMemberStripRefusal;
  snapshotsRemoved: number;
};

const NOTHING_STRIPPED = {
  filesTouched: [],
  importersRemoved: 0,
  packagesRemoved: 0,
  refusal: null,
  snapshotsRemoved: 0,
} as const;

/**
 * Writes the staged pair only after the outcome is `stripped` AND passes
 * `checkStrippedPair`, which runs here as well as inside the stripper so an
 * injected or faulty stripper still cannot write a pair that fails it. A
 * staging tree carrying neither file has nothing to strip.
 */
export const applyPnpmMemberStrip = (
  stagingRoot: string,
  transform: PnpmMemberStripTransform,
  strip: PnpmMemberStripper
): PnpmMemberStripResult => {
  const paths = {
    lockfile: path.join(stagingRoot, transform.lockfile),
    workspace: path.join(stagingRoot, transform.workspace),
  };
  const present = {
    lockfile: existsSync(paths.lockfile),
    workspace: existsSync(paths.workspace),
  };

  if (!present.lockfile && !present.workspace) return NOTHING_STRIPPED;

  if (!present.lockfile || !present.workspace) {
    const missing = present.lockfile ? 'workspace' : 'lockfile';

    return {
      ...NOTHING_STRIPPED,
      refusal: {
        detail: 'staged without its pnpm counterpart file',
        file: paths[missing],
        token: 'unparseable',
      },
    };
  }

  const input = {
    lockfile: readFileSync(paths.lockfile, 'utf8'),
    member: transform.member,
    workspace: readFileSync(paths.workspace, 'utf8'),
  };
  const stripped = strip(input);
  const outcome =
    stripped.kind === 'stripped' ?
      (checkStrippedPair(input, stripped) ?? stripped)
    : stripped;

  if (outcome.kind === 'noop') return NOTHING_STRIPPED;

  if (outcome.kind === 'refused') {
    return {
      ...NOTHING_STRIPPED,
      refusal: {
        detail: outcome.detail,
        file: paths[outcome.file],
        token: outcome.token,
      },
    };
  }

  atomicWriteFileSync(paths.workspace, outcome.workspace);
  atomicWriteFileSync(paths.lockfile, outcome.lockfile);

  return {
    filesTouched: [transform.workspace, transform.lockfile],
    importersRemoved: outcome.removed.importers.length,
    packagesRemoved: outcome.removed.packages.length,
    refusal: null,
    snapshotsRemoved: outcome.removed.snapshots.length,
  };
};
