/**
 * `gaia finding-class <class>`: exit 0 when the class is valid under the
 * vocabulary (the built-in buckets widened by the project's
 * `.gaia/finding-classes.json`), 1 when it is not. The shell filer asks this
 * instead of restating the buckets. An unreadable project vocabulary answers
 * 1, so a caller that diverts on an invalid class fails closed.
 */
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {
  isValidFindingClass,
  readProjectFindingClassesChecked,
} from './finding-class.js';

const HELP_TEXT = `Usage: gaia finding-class <class>

  Exit 0 when <class> is a valid finding class, 1 when it is not.
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

const INVALID_CLASS_EXIT_CODE = 1;

type RunOptions = {cwd?: string};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const findingClass = argv[0];

  if (findingClass !== undefined && HELP_TOKENS.has(findingClass)) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  if (findingClass === undefined || argv.length !== 1) {
    structuredError({
      code: 'invalid_arguments',
      message: 'finding-class takes exactly one class',
      subcommand: 'finding-class',
    });

    return EXIT_CODES.INVALID_ARGUMENTS;
  }

  const repoRoot = resolveRepoRoot(options.cwd ?? process.cwd());
  const {malformed, vocabulary} = readProjectFindingClassesChecked(repoRoot);

  if (malformed) return INVALID_CLASS_EXIT_CODE;

  return isValidFindingClass(findingClass, vocabulary) ?
      EXIT_CODES.OK
    : INVALID_CLASS_EXIT_CODE;
};
