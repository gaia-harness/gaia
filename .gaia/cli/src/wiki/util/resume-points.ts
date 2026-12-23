import {runGit} from './git.js';

/**
 * Map each non-merge commit in `<sinceSha>..HEAD` to the commit a reader that
 * stops after it can record as the next `<sinceSha>`, or to null when the walk
 * finds none that is safe. A null can be too careful, while a merge that is
 * never listed is still open; a commit it names is always safe.
 *
 * `X..HEAD` leaves out only X's ancestors, so in a history with parallel
 * branches the commit read last is a safe X when everything read before it is
 * its ancestor. A merge is never listed but can be that X: the last commit
 * read before a merge that joins the branches gets the merge's SHA.
 *
 * The walk uses the order `commitDetails` lists in, merges included.
 */
export const resumePoints = (
  sinceSha: string,
  cwd: string
): Map<string, null | string> => {
  const since = runGit(['rev-parse', '--verify', `${sinceSha}^{commit}`], {
    cwd,
  }).trim();
  const walk = runGit(
    ['rev-list', '--reverse', '--topo-order', '--parents', `${since}..HEAD`],
    {cwd}
  )
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => line.split(' '));

  const points = new Map<string, null | string>();
  // The commits read so far that no later one descends from. `since` starts
  // there: a branch cut before it does not contain it.
  const openHeads = new Set([since]);
  let lastListed: string | undefined;

  for (const [index, [sha = '', ...parents]] of walk.entries()) {
    for (const parent of parents) openHeads.delete(parent);
    openHeads.add(sha);

    if (parents.length < 2) {
      lastListed = sha;
      points.set(sha, null);
    }

    // HEAD is safe even when `since` is not its ancestor and so stays open.
    const isSafe = openHeads.size === 1 || index === walk.length - 1;

    if (isSafe && lastListed !== undefined) points.set(lastListed, sha);
  }

  return points;
};
