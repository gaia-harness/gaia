/** What the paths a fix declared reach in the tree. */
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {FixAbandoned} from './fix-abandoned.js';
import type {FixSession} from './fix-session.js';
import {declaredPaths, trackedChanges, untrackedPaths} from './fix-session.js';
import {git} from './step-helpers.js';
import {listUntrackedPaths} from './tree-check.js';

/**
 * The declared paths a commit may stage by name: each that names one file, and
 * each that matches nothing, which git then refuses. A folder or a glob is left
 * out, since a file it covers may be one a person saved meanwhile; the tracked
 * changes under it are staged by their own names.
 */
export const stageablePaths = (session: FixSession): string[] => {
  const {context} = session;
  const {root} = context;

  return declaredPaths(session).filter((file) => {
    const listed = git(
      context,
      ...gitZArgs('ls-files', [
        '--cached',
        '--others',
        '--exclude-standard',
        '--',
        file,
      ])
    );

    if (listed.exitCode !== 0) {
      throw new FixAbandoned(
        `git could not read the declared path ${file}: ${listed.stderr.trim().slice(-300)}`,
        'git could not read a declared path'
      );
    }

    const matched = splitZStream(listed.stdout);

    return (
      matched.length === 0 ||
      matched.includes(path.relative(root, path.resolve(root, file)))
    );
  });
};

/** Every path the fix's commit stages, each read literally. */
export const commitPaths = (session: FixSession): string[] => [
  ...new Set([...stageablePaths(session), ...trackedChanges(session.context)]),
];

/**
 * The untracked files nobody declared, which a person may have made. One that a
 * declared folder or glob covers is left out: the fixer laid claim to it, so the
 * verifier still refuses it until it is declared by its own path.
 */
export const undeclaredUntracked = (session: FixSession): string[] => {
  const untracked = untrackedPaths(session.context);
  const declared = declaredPaths(session);

  if (declared.length === 0) return untracked;

  const covered = listUntrackedPaths(session.context, declared);

  // Unlisted, none is known to be uncovered, so the verifier judges them all.
  if (covered === undefined) return [];

  return untracked.filter((file) => !covered.includes(file));
};
