/**
 * Marks the files a fix added intent-to-add while the fix tier's checks run.
 */
import {gitZArgs, splitZStream} from '../util/git-z.js';
import type {FlowContext} from './state.js';
import {git} from './step-helpers.js';

type GitContext = Pick<FlowContext, 'effects' | 'root'>;

// Marks the untracked ones among `newFiles` intent-to-add, so a check that
// lists what git tracks (the release staging behind the distribution checks)
// sees them as the commit will hold them. An untracked file outside `newFiles`
// stays unmarked: the commit leaves it out, so no check reads it either.
// Returns the marked paths; none when git cannot list or mark them, which
// leaves the checks as blind to them as before.
const markNewFiles = (
  context: GitContext,
  newFiles: readonly string[]
): string[] => {
  if (newFiles.length === 0) return [];

  const listed = git(
    context,
    ...gitZArgs('ls-files', ['--others', '--exclude-standard'])
  );
  const added =
    listed.exitCode === 0 ?
      splitZStream(listed.stdout).filter((file) => newFiles.includes(file))
    : [];

  if (added.length === 0) return [];

  const marked = git(
    context,
    '--literal-pathspecs',
    'add',
    '--intent-to-add',
    '--',
    ...added
  );

  return marked.exitCode === 0 ? added : [];
};

/** Runs `checks` with the untracked ones among `newFiles` marked intent-to-add, and takes the marks off after. */
export const withNewFilesMarked = async <Result>(
  context: GitContext,
  newFiles: readonly string[],
  checks: () => Promise<Result>
): Promise<Result> => {
  const marked = markNewFiles(context, newFiles);

  try {
    return await checks();
  } finally {
    // The marks come off again, so the fix's session reads its new files as
    // untracked, as it did before the gate. A process killed before this leaves
    // them marked, which changes little: each is a path the fix's commit stages
    // anyway, and a hard reset removes a marked file as a clean removes an
    // untracked one.
    if (marked.length > 0) {
      git(context, '--literal-pathspecs', 'reset', '-q', '--', ...marked);
    }
  }
};
