/** Whether the changes since a clean record's head are proven prose only. */
import path from 'node:path';
import type {readPathClasses} from './path-classes.js';
import {whyNotProse} from './prose-only.js';
import type {FlowContext} from './state.js';
import {git, showAt} from './step-helpers.js';
import {instructionProseFor, unprovableModePaths} from './tier-paths.js';

// Matched against a file's base name: the common JavaScript, shell, Python, Go
// and Ruby test file spellings, Django's `tests.py` and pytest's `conftest.py`.
const TEST_FILE =
  /(?:(?:^|[._-])(?:(?:test|spec|e2e)\.[cm]?[jt]sx?|test\.(?:py|go|rb|sh))|\.bats|^test_.*\.(?:py|rb|sh)|^(?:tests|conftest)\.py|_spec\.rb)$/;

/** Whether `file` is spelled as a test file. */
export const isTestFile = (file: string): boolean =>
  TEST_FILE.test(path.posix.basename(file));

/**
 * Whether a test file sits in `file`'s own folder, where the Markdown beside it
 * is likely an expected output; undefined when git cannot list the folder.
 */
const isBesideTest = (
  context: FlowContext,
  file: string
): boolean | undefined => {
  const folder = path.posix.dirname(file);
  const listed = git(context, 'ls-files', '-z', '--', `:(literal)${folder}`);

  if (listed.exitCode !== 0) return undefined;

  return listed.stdout
    .split('\0')
    .some((entry) => path.posix.dirname(entry) === folder && isTestFile(entry));
};

/** Why the changes since `ancestor` are not proven prose only, if they are not. */
export const whyNotProseTier = (
  context: FlowContext,
  {
    ancestor,
    classes,
    paths,
  }: {
    ancestor: string;
    classes: ReturnType<typeof readPathClasses>;
    paths: readonly string[];
  }
): string | undefined => {
  const merges = git(context, 'rev-list', '--merges', `${ancestor}..HEAD`);

  // A catch-up merge brings base-branch changes into the prose check's range.
  if (merges.exitCode !== 0 || merges.stdout.trim() !== '') {
    return 'a merge commit is in the delta';
  }

  const unprovable = unprovableModePaths(context, `${ancestor}..HEAD`);

  if (unprovable === undefined) return 'the file modes could not be read';

  const isInstruction = instructionProseFor(context, classes);

  for (const file of paths) {
    if (unprovable.has(file)) {
      return `${file} changes its file mode, or is a link or submodule`;
    }

    if (isInstruction(file)) return `${file} is instruction prose`;

    const why = whyNotProse({
      after: showAt(context, 'HEAD', file),
      before: showAt(context, ancestor, file),
      file,
    });

    if (why !== undefined) return why;

    if (isBesideTest(context, file) !== false) {
      return `${file} sits beside a test file, or its folder cannot be listed`;
    }
  }

  return undefined;
};
