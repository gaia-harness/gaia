/**
 * Marks the files a fix added intent-to-add while the fix tier's checks run.
 */
import {gitZArgs, splitZStream} from '../util/git-z.js';
import type {ProcessResult} from '../util/run-process.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {git, succeeded} from './step-helpers.js';

type GitContext = Pick<FlowContext, 'auditFolder' | 'effects' | 'root'>;

const logFailure = (
  context: GitContext,
  failed: 'list' | 'mark' | 'reset'
): void => {
  logEvent(context, {failed, kind: 'gate-new-files'});
};

// Marks the untracked files `newFiles` names intent-to-add, so a check that
// lists what git tracks (the release staging behind the distribution checks)
// sees them as the commit will hold them. `newFiles` are the fix's declared
// pathspecs, which its commit stages with `git add -A --`, so the listing
// takes them with the same pathspec rules rather than matching them as
// strings: a declared directory, `./` path or glob marks what the commit
// stages. An untracked file outside them stays unmarked, since the commit
// leaves it out. When git cannot list or mark them, the checks run without
// the marks.
const markNewFiles = (
  context: GitContext,
  newFiles: readonly string[]
): string[] => {
  if (newFiles.length === 0) return [];

  const listed = git(
    context,
    ...gitZArgs('ls-files', [
      '--others',
      '--exclude-standard',
      '--',
      ...newFiles,
    ])
  );

  if (listed.exitCode !== 0) {
    logFailure(context, 'list');

    return [];
  }

  const added = splitZStream(listed.stdout);

  if (added.length === 0) return [];

  const marked = git(
    context,
    '--literal-pathspecs',
    'add',
    '--intent-to-add',
    '--',
    ...added
  );

  if (marked.exitCode !== 0) {
    logFailure(context, 'mark');

    return [];
  }

  return added;
};

// Takes the marks off again, so the fix's session reads its new files as
// untracked, as it did before the gate. A process killed before this leaves
// them marked, which changes little: each is a path the fix's commit stages
// anyway, and a hard reset removes a marked file as a clean removes an
// untracked one.
const resetMarks = (
  context: GitContext,
  marked: readonly string[]
): ProcessResult | undefined => {
  if (marked.length === 0) return undefined;

  const reset = git(
    context,
    '--literal-pathspecs',
    'reset',
    '-q',
    '--',
    ...marked
  );

  if (reset.exitCode !== 0) logFailure(context, 'reset');

  return reset;
};

/** Runs `checks` with the untracked files `newFiles` names marked intent-to-add, and takes the marks off after; throws when they cannot come off. */
export const withNewFilesMarked = async <Result>(
  context: GitContext,
  newFiles: readonly string[],
  checks: () => Promise<Result>
): Promise<Result> => {
  const marked = markNewFiles(context, newFiles);
  let result: Result;

  try {
    result = await checks();
  } catch (error) {
    resetMarks(context, marked);

    throw error;
  }

  // A failed reset overrides the checks' verdict, because marks left in the
  // index would reach whatever the run does next.
  const reset = resetMarks(context, marked);

  if (reset !== undefined) succeeded("git reset of the fix's new files", reset);

  return result;
};
