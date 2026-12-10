/** What a file held at the `--base` commit, for the rules that measure a change. */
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

// Only the existence probe's failure means "absent at the base"; a show that
// fails after it throws, so an unreadable base never passes for a new file.
const textAtCommit = (
  root: string,
  commit: string,
  relative: string
): string | undefined => {
  try {
    execGaiaGitRaw(
      ['-C', root, 'cat-file', '-e', `${commit}:${relative}`],
      root
    );
  } catch {
    return undefined;
  }

  return execGaiaGitRaw(['-C', root, 'show', `${commit}:${relative}`], root);
};

// Pairing is quadratic in added times deleted files. Past the limit git pairs
// only identical content, so a moved and edited file reads as new.
const RENAME_LIMIT = 1000;
const RENAME_TIMEOUT_IN_MILLISECONDS = 60_000;

// New path to old, since `commit`. The similarity floor stays at git's default:
// a lower one pairs a new file with a deleted one it only shares helpers with.
// It is measured against the larger file, so a moved file that doubled reads as
// new.
const renamesSince = (
  root: string,
  commit: string
): ReadonlyMap<string, string> => {
  const records = splitZStream(
    execGaiaGitRaw(
      [
        '-C',
        root,
        'diff',
        '--name-status',
        '-z',
        '--find-renames',
        `-l${RENAME_LIMIT}`,
        '--diff-filter=R',
        commit,
      ],
      root,
      {timeoutInMilliseconds: RENAME_TIMEOUT_IN_MILLISECONDS}
    )
  );
  const renames = new Map<string, string>();

  for (let index = 0; index + 2 < records.length; index += 3) {
    renames.set(records[index + 2] ?? '', records[index + 1] ?? '');
  }

  return renames;
};

/** Reads `commit` in `root`; the rename list is read once, and only when needed. */
export const createTextAtBase = (root: string, commit: string): TextAtBase => {
  let renames: ReadonlyMap<string, string> | undefined;

  return (relative, isRenameSource) => {
    const text = textAtCommit(root, commit, relative);

    if (text !== undefined) return text;

    renames ??= renamesSince(root, commit);
    const oldPath = renames.get(relative);

    return oldPath !== undefined && isRenameSource(oldPath) ?
        textAtCommit(root, commit, oldPath)
      : undefined;
  };
};
