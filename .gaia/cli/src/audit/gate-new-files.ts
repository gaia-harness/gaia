/**
 * The files a fix added: marked intent-to-add while the fix tier's checks run,
 * and refused when the fixer's result does not declare them.
 */
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {FixAbandoned} from './fix-abandoned.js';
import type {GateStep} from './gate-steps.js';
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
// untracked, as it did before the gate. A failed reset throws, even after the
// checks threw, because marks left in the index reach whatever the run does
// next. A process killed before this leaves them marked, and the next audit's
// preflight refuses the tree, since an intent-to-add entry is a tracked change.
const takeMarksOff = (
  context: GitContext,
  marked: readonly string[],
  cause?: unknown
): void => {
  if (marked.length === 0) return;

  const reset = git(
    context,
    '--literal-pathspecs',
    'reset',
    '-q',
    '--',
    ...marked
  );

  if (reset.exitCode === 0) return;

  logFailure(context, 'reset');
  succeeded("git reset of the fix's new files", reset, cause);
};

export const UNDECLARED_FILES_STEP_NAME = 'undeclared-files';

/**
 * Fails on an untracked file the fix did not declare: the checks after it read
 * the file, and the commit leaves it out. `declared` has its marks on by then,
 * so git lists only the other files; it is still taken out by name, for a run
 * whose marks failed, and never in the arguments: the gate log holds those, and
 * a security writer's test named in the log takes the repair from the fixer.
 * Known limit: git does not list a file the clone excludes locally, so a fix
 * that imports one passes, and the commit leaves that file out.
 */
export const undeclaredFilesStep = (
  {root}: Pick<FlowContext, 'root'>,
  declared: readonly string[]
): GateStep => ({
  args: [
    '-C',
    root,
    ...gitZArgs('ls-files', ['--others', '--exclude-standard']),
  ],
  command: 'git',
  // A failed or timed-out listing prints nothing, which would read as no
  // undeclared file; no repair can fix it, so it abandons the fix.
  judge: ({exitCode, stdout}) => {
    if (exitCode !== 0) {
      const reason = 'git could not list the untracked files';

      throw new FixAbandoned(`gate: ${reason}`, reason);
    }

    const undeclared = splitZStream(stdout).filter(
      (file) => !declared.includes(file)
    );

    return undeclared.length === 0 ?
        {isFailing: false, log: ''}
      : {
          isFailing: true,
          log: [
            'Untracked files the result file does not declare, which the commit would leave out:',
            ...undeclared.map((file) => `  ${file}`),
            "For each one that the fix or one of its checks made: when the fix needs it and the entry's scope budget allows it, list it in `changed_paths`, at the top level and in that entry; otherwise delete it with `rm`, and move what the fix needs from it into a file within the budget. Neither list nor delete any other file: a person may have made it.",
            '',
          ].join('\n'),
        };
  },
  name: UNDECLARED_FILES_STEP_NAME,
  timeoutSeconds: 60,
});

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
    takeMarksOff(context, marked, error);

    throw error;
  }

  takeMarksOff(context, marked);

  return result;
};
