/**
 * The files a fix added: marked intent-to-add while the fix tier's checks run,
 * and refused when the fixer's result does not declare them.
 */
import path from 'node:path';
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

const abandonUnlisted = (exitCode: number): void => {
  if (exitCode === 0) return;

  const reason = 'git could not list the untracked files';

  throw new FixAbandoned(`gate: ${reason}`, reason);
};

const SCRIPT_FILE = /\.[cm]?[jt]sx?$/u;
const IMPORT_SPECIFIER =
  /\b(?:from|import|require)\s*(?:\(\s*)?['"](?<specifier>[^'"\n]+)['"]/gu;
const ALIAS_PREFIX = /^(?:~\/|@\/|#(?=\.))/u;

// Whether `specifier`, written in `importer`, can name `file`. An alias or a
// bare path is matched as a path suffix, since the tsconfig that maps it is not
// read; a bare name with no slash is a package.
const canName = (
  importer: string,
  specifier: string,
  file: string
): boolean => {
  const [written = ''] = specifier.split('?');
  const names = [file, file.replace(SCRIPT_FILE, '')];

  names.push(...names.map((name) => name.replace(/\/index$/u, '')));

  const wanted = [written, written.replace(SCRIPT_FILE, '')];

  if (written.startsWith('.')) {
    return wanted.some((name) =>
      names.includes(path.posix.join(path.posix.dirname(importer), name))
    );
  }

  if (!ALIAS_PREFIX.test(written) && !written.includes('/')) return false;

  return wanted.some((name) => {
    const suffix = name.replace(ALIAS_PREFIX, '');

    return names.some(
      (target) => target === suffix || target.endsWith(`/${suffix}`)
    );
  });
};

// The files this clone's `info/exclude` hides that a declared script imports.
// The audit writes every file untracked at its start there, so the listing of
// undeclared files never shows one, yet the checks read it and the commit leaves
// it out. An import written any other way (a stylesheet's, a shell `source`, a
// path built at run time) is not seen.
const hiddenImports = (
  context: GitContext,
  declared: readonly string[]
): string[] => {
  if (declared.length === 0) return [];

  const tracked = git(context, ...gitZArgs('ls-files', ['--', ...declared]));

  abandonUnlisted(tracked.exitCode);

  const imports = splitZStream(tracked.stdout)
    .filter((file) => SCRIPT_FILE.test(file))
    .flatMap((importer) => {
      const text =
        context.effects.readFile(path.join(context.root, importer)) ?? '';

      return [...text.matchAll(IMPORT_SPECIFIER)].map(
        (match) => [importer, match.groups?.specifier ?? ''] as const
      );
    });

  if (imports.length === 0) return [];

  const exclude = git(
    context,
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'info/exclude'
  );

  abandonUnlisted(exclude.exitCode);

  const excludeFile = exclude.stdout.trim();

  // git exits non-zero on a missing `--exclude-from` file, and a clone made
  // without git's template has none, so nothing is hidden there.
  if (context.effects.readFile(excludeFile) === undefined) return [];

  const hidden = git(
    context,
    ...gitZArgs('ls-files', [
      '--others',
      '--ignored',
      `--exclude-from=${excludeFile}`,
    ])
  );

  abandonUnlisted(hidden.exitCode);

  return splitZStream(hidden.stdout).filter((file) =>
    imports.some(([importer, specifier]) => canName(importer, specifier, file))
  );
};

/**
 * Fails on an untracked file the fix did not declare: the checks after it read
 * the file, and the commit leaves it out. `declared` has its marks on by then,
 * so git lists only the other files; it is still taken out by name, for a run
 * whose marks failed, and never in the arguments: the gate log holds those, and
 * a security writer's test named in the log takes the repair from the fixer.
 * It fails too on a locally excluded file a declared script imports.
 */
export const undeclaredFilesStep = (
  context: GitContext,
  declared: readonly string[]
): GateStep => ({
  args: [
    '-C',
    context.root,
    ...gitZArgs('ls-files', ['--others', '--exclude-standard']),
  ],
  command: 'git',
  // A failed or timed-out listing prints nothing, which would read as no
  // undeclared file; no repair can fix it, so it abandons the fix.
  judge: ({exitCode, stdout}) => {
    abandonUnlisted(exitCode);

    const undeclared = splitZStream(stdout).filter(
      (file) => !declared.includes(file)
    );
    const hidden = hiddenImports(context, declared);
    const log = [
      ...(undeclared.length === 0 ?
        []
      : [
          'Untracked files the result file does not declare, which the commit would leave out:',
          ...undeclared.map((file) => `  ${file}`),
          "For each: when the fix needs it and the entry's scope budget allows it, list it in `changed_paths`, at the top level and in that entry; otherwise delete it with `rm`, and move what the fix needs from it into a file within the budget.",
          '',
        ]),
      ...(hidden.length === 0 ?
        []
      : [
          'Imported files that git excludes locally, which the commit would leave out:',
          ...hidden.map((file) => `  ${file}`),
          "Each was not made by this fix or cannot be committed: do not delete, edit or declare it. Remove the import, and write what the fix needs into a new file within the entry's scope budget.",
          '',
        ]),
    ].join('\n');

    return {isFailing: log !== '', log};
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
