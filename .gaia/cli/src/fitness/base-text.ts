/** What a file held at the `--base` commit, for the rules that measure a change. */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {execGaiaGitRaw} from '../util/git-env.js';
import {splitZStream} from '../util/git-z.js';
import {linesLeft} from '../util/lines-left.js';

/**
 * A path's text at the base commit, read under its old path when the change
 * renamed it and `isRenameSource` accepts that path, undefined when neither is
 * there.
 */
export type TextAtBase = (
  relative: string,
  isRenameSource: (oldPath: string) => boolean
) => string | undefined;

/**
 * The full 40-character commit `revision` names in `root`'s repository;
 * throws when it names none, so a mistyped base cannot read as a base where
 * every file is new.
 */
export const resolveCommit = (root: string, revision: string): string => {
  try {
    return execGaiaGitRaw(
      ['-C', root, 'rev-parse', '--verify', '--quiet', `${revision}^{commit}`],
      root
    ).trim();
  } catch {
    throw new Error(`--base ${revision} names no commit in this repository`);
  }
};

// A hung git (a lazy fetch from a stuck promisor remote) must not hang the check.
const GIT_TIMEOUT_IN_MILLISECONDS = 60_000;

// Only an empty tree listing means "absent at the base". It reads trees, not
// blobs, so a blob a partial (blob-filtered) clone cannot fetch is listed and then
// fails the show: an unreadable base throws, never passing for a new file.
const textAtCommit = (
  root: string,
  commit: string,
  relative: string
): string | undefined => {
  const listed = execGaiaGitRaw(
    ['-C', root, 'ls-tree', '--name-only', commit, '--', relative],
    root,
    {timeoutInMilliseconds: GIT_TIMEOUT_IN_MILLISECONDS}
  );

  if (listed === '') return undefined;

  return execGaiaGitRaw(['-C', root, 'show', `${commit}:${relative}`], root, {
    timeoutInMilliseconds: GIT_TIMEOUT_IN_MILLISECONDS,
  });
};

// Pairing is quadratic in added times deleted files. Past the limit git pairs
// only identical content, so a moved and edited file reads as new.
const RENAME_LIMIT = 1000;

// Git scores a pair against the larger file, so a moved file that more than
// doubled scores under its default of 50. The floor goes below that, and a pair
// scoring under the default counts only when the new file keeps nearly all of
// the old one's lines: a new file that only shares helpers with a deleted one
// does not.
const RENAME_FLOOR_PERCENT = 10;
const DEFAULT_RENAME_PERCENT = 50;
const KEPT_LINES_FRACTION = 0.9;

type Rename = {oldPath: string; score: number};

const keepsNearlyAllLines = (oldText: string, newText: string): boolean => {
  const oldLines = oldText.split('\n');
  const kept =
    oldLines.length - linesLeft(oldLines, newText.split('\n')).length;

  return kept >= oldLines.length * KEPT_LINES_FRACTION;
};

// New path to old, since `commit`.
const renamesSince = (
  root: string,
  commit: string
): ReadonlyMap<string, Rename> => {
  const records = splitZStream(
    execGaiaGitRaw(
      [
        '-C',
        root,
        'diff',
        '--name-status',
        '-z',
        `--find-renames=${RENAME_FLOOR_PERCENT}%`,
        `-l${RENAME_LIMIT}`,
        '--diff-filter=R',
        commit,
      ],
      root,
      {timeoutInMilliseconds: GIT_TIMEOUT_IN_MILLISECONDS}
    )
  );
  const renames = new Map<string, Rename>();

  // Each record is `R<score>`, the old path, then the new one.
  for (let index = 0; index + 2 < records.length; index += 3) {
    renames.set(records[index + 2] ?? '', {
      oldPath: records[index + 1] ?? '',
      score: Number((records[index] ?? '').slice(1)),
    });
  }

  return renames;
};

// The paths at `commit` whose working copy does not differ from it.
const unchangedSince = (root: string, commit: string): ReadonlySet<string> => {
  const pathsOf = (args: readonly string[]): string[] =>
    splitZStream(
      execGaiaGitRaw(['-C', root, ...args], root, {
        timeoutInMilliseconds: GIT_TIMEOUT_IN_MILLISECONDS,
      })
    );
  const changed = new Set(
    pathsOf(['diff', '--name-only', '-z', '--no-renames', commit])
  );

  return new Set(
    pathsOf(['ls-tree', '-r', '--name-only', '-z', commit]).filter(
      (relative) => !changed.has(relative)
    )
  );
};

/**
 * Reads `commit` in `root`. An unchanged path is read from the working copy,
 * since two git processes for every long file make the check slow. The change
 * and rename lists are each read once, and only when needed.
 */
export const createTextAtBase = (root: string, commit: string): TextAtBase => {
  let renames: ReadonlyMap<string, Rename> | undefined;
  let unchanged: ReadonlySet<string> | undefined;

  return (relative, isRenameSource) => {
    unchanged ??= unchangedSince(root, commit);

    if (unchanged.has(relative)) {
      return readFileSync(path.join(root, relative), 'utf8');
    }

    const text = textAtCommit(root, commit, relative);

    if (text !== undefined) return text;

    renames ??= renamesSince(root, commit);
    const rename = renames.get(relative);

    if (rename === undefined || !isRenameSource(rename.oldPath)) {
      return undefined;
    }

    const oldText = textAtCommit(root, commit, rename.oldPath);

    if (oldText === undefined || rename.score >= DEFAULT_RENAME_PERCENT) {
      return oldText;
    }

    return (
        keepsNearlyAllLines(
          oldText,
          readFileSync(path.join(root, relative), 'utf8')
        )
      ) ?
        oldText
      : undefined;
  };
};
