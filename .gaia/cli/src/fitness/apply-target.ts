import {lstatSync, readdirSync, readFileSync, realpathSync} from 'node:fs';
import path from 'node:path';
import {isInsideRoot} from './context.js';

const VENDOR_PIN_DIRECTORY = '.gaia/vendor';

/** Repo-relative, forward-slash, normalized; undefined for an absolute, empty or climbing path. */
export const normalizeTarget = (target: string): string | undefined => {
  if (target === '' || target.includes('\\') || path.isAbsolute(target)) {
    return undefined;
  }

  const normalized = path.posix.normalize(target);

  if (
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    path.posix.isAbsolute(normalized)
  ) {
    return undefined;
  }

  return normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
};

/** Each vendor pin's `target`, repo-relative. A pin without a readable target is skipped: the classifier already fails closed on it. */
const vendorTargets = (root: string): string[] => {
  const directory = path.join(root, VENDOR_PIN_DIRECTORY);
  let names: string[];

  try {
    names = readdirSync(directory).filter((name) => name.endsWith('.json'));
  } catch {
    return [];
  }

  const targets: string[] = [];

  for (const name of names) {
    try {
      const parsed: unknown = JSON.parse(
        readFileSync(path.join(directory, name), 'utf8')
      );
      const value =
        parsed !== null && typeof parsed === 'object' ?
          (parsed as {target?: unknown}).target
        : undefined;
      const normalized =
        typeof value === 'string' ? normalizeTarget(value) : undefined;

      if (normalized !== undefined) targets.push(normalized);
    } catch {
      // an unreadable pin is the classifier's failure to report, not this walk's
    }
  }

  return targets;
};

/**
 * Walks every component from the root to the target. A symlink is acceptable
 * only when it resolves inside the project and outside every vendored tree; a
 * path that does not exist yet has no further components to follow. A final
 * component that is itself a symlink is refused, because the write replaces
 * the path rather than writing through it.
 */
export const findSymlinkProblem = (
  root: string,
  target: string
): string | undefined => {
  const realRoot = realpathSync(root);
  const vendored = vendorTargets(root);

  const problemWith = (resolved: string): string | undefined => {
    if (!isInsideRoot(realRoot, resolved)) {
      return 'target passes through a symlink that leaves the project root';
    }

    const relative = path
      .relative(realRoot, resolved)
      .split(path.sep)
      .join('/');

    return (
        vendored.some(
          (tree) => relative === tree || relative.startsWith(`${tree}/`)
        )
      ) ?
        'target resolves into a vendored tree'
      : undefined;
  };

  let current = root;
  let finalLink: string | undefined;

  for (const part of target.split('/')) {
    finalLink = undefined;
    current = path.join(current, part);

    let isLink: boolean;

    try {
      isLink = lstatSync(current).isSymbolicLink();
    } catch {
      return undefined;
    }

    if (isLink) {
      let resolved: string;

      try {
        resolved = realpathSync(current);
      } catch {
        return 'target passes through a symlink that does not resolve';
      }

      const problem = problemWith(resolved);

      if (problem !== undefined) return problem;

      finalLink = resolved;
    }
  }

  const finalProblem = problemWith(realpathSync(current));

  if (finalProblem !== undefined || finalLink === undefined) {
    return finalProblem;
  }

  // The write renames a temporary file over the path, which would swap the link for a regular file and leave the file it points at unfixed.
  return `target is a symlink to ${path
    .relative(realRoot, finalLink)
    .split(path.sep)
    .join('/')}; fix that file instead`;
};
