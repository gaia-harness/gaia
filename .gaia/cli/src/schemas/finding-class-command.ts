/**
 * `gaia finding-class [--filing] <class>`: exit 0 when the class is valid under
 * the vocabulary (the built-in buckets widened by the project's
 * `.gaia/finding-classes.json`), 1 when it is not. `--filing` also accepts an
 * unseeded, well-shaped closed-bucket class. The shell filer asks this instead
 * of restating the buckets. An unreadable project vocabulary answers 1, so the
 * debt filer treats every class as malformed and every finding as
 * security-class. Outside a git tree there is no project vocabulary, and the
 * built-in one answers. Inside one, a root git cannot resolve counts as an
 * unreadable vocabulary.
 */
import {existsSync} from 'node:fs';
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {
  EMPTY_FINDING_CLASS_VOCABULARY,
  isFileableFindingClass,
  isValidFindingClass,
  readProjectFindingClassesChecked,
} from './finding-class.js';
import type {ProjectFindingClassesRead} from './finding-class.js';

const HELP_TEXT = `Usage: gaia finding-class [--filing] <class>

  Exit 0 when <class> is a valid finding class, 1 when it is not.
  --filing  also accept an unseeded, well-shaped closed-bucket class.
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

const FILING_FLAG = '--filing';

const INVALID_CLASS_EXIT_CODE = 1;

type RunOptions = {cwd?: string};

// Asks the filesystem, not git: a git failure and its message cannot say
// whether `directory` is in a checkout.
const isInsideCheckout = (directory: string): boolean =>
  existsSync(path.join(directory, '.git')) ||
  (path.dirname(directory) !== directory &&
    isInsideCheckout(path.dirname(directory)));

const readVocabulary = (cwd: string): ProjectFindingClassesRead => {
  let repoRoot: string;

  try {
    repoRoot = resolveRepoRoot(cwd);
  } catch (error) {
    const isMalformed = isInsideCheckout(path.resolve(cwd));

    if (isMalformed) {
      structuredError({
        code: 'malformed_finding_classes',
        message: `cannot resolve the repository root: ${error instanceof Error ? error.message : String(error)}`,
      });
    }

    return {
      malformed: isMalformed,
      vocabulary: EMPTY_FINDING_CLASS_VOCABULARY,
    };
  }

  return readProjectFindingClassesChecked(repoRoot);
};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const isFiling = argv[0] === FILING_FLAG;
  const classArguments = isFiling ? argv.slice(1) : argv;
  const findingClass = classArguments[0];

  if (findingClass !== undefined && HELP_TOKENS.has(findingClass)) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  if (findingClass === undefined || classArguments.length !== 1) {
    structuredError({
      code: 'invalid_arguments',
      message: 'finding-class takes exactly one class',
      subcommand: 'finding-class',
    });

    return EXIT_CODES.INVALID_ARGUMENTS;
  }

  const {malformed, vocabulary} = readVocabulary(options.cwd ?? process.cwd());

  if (malformed) return INVALID_CLASS_EXIT_CODE;

  const isAccepted = isFiling ? isFileableFindingClass : isValidFindingClass;

  return isAccepted(findingClass, vocabulary) ?
      EXIT_CODES.OK
    : INVALID_CLASS_EXIT_CODE;
};
