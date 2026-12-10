/** What a file held at the `--base` commit, for the rules that measure a change. */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {execGaiaGitRaw} from '../util/git-env.js';
import {splitZStream} from '../util/git-z.js';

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

// Only the existence probe's failure means "absent at the base"; a probe that
// times out and a show that fails after it throw, so an unreadable base never
// passes for a new file.
const textAtCommit = (
  root: string,
  commit: string,
  relative: string
): string | undefined => {
  try {
    execGaiaGitRaw(
      ['-C', root, 'cat-file', '-e', `${commit}:${relative}`],
      root,
      {timeoutInMilliseconds: GIT_TIMEOUT_IN_MILLISECONDS}
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ETIMEDOUT') throw error;

    return undefined;
  }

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
  const available = new Map<string, number>();

  for (const line of newText.split('\n')) {
    available.set(line, (available.get(line) ?? 0) + 1);
  }

  const oldLines = oldText.split('\n');
  let kept = 0;

  for (const line of oldLines) {
    const count = available.get(line) ?? 0;

    if (count > 0) {
      kept += 1;
      available.set(line, count - 1);
    }
  }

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

/** Reads `commit` in `root`; the rename list is read once, and only when needed. */
export const createTextAtBase = (root: string, commit: string): TextAtBase => {
  let renames: ReadonlyMap<string, Rename> | undefined;

  return (relative, isRenameSource) => {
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
