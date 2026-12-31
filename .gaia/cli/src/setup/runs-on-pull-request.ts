/**
 * `gaia setup runs-on-pull-request --base <branch>` handler.
 *
 * Reads a GitHub Actions workflow on stdin and says whether GitHub starts it
 * for a pull request into <branch>. `required-ci-checks.sh` asks before a merge
 * waits for that workflow's jobs or /setup-gaia requires them, because a job
 * that never starts would hold the merge forever.
 *
 * It reads the event and its branch filters only. A `paths` filter counts as a
 * workflow that runs: whether it does depends on the pull request's files, and
 * GitHub's own required checks wait there too.
 */
import {FAILSAFE_SCHEMA, load} from 'js-yaml';
import {readFileSync} from 'node:fs';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {parseValueFlags} from '../util/parse-value-flags.js';

const SUBCOMMAND = 'setup runs-on-pull-request';

const HELP_TEXT = `Usage: gaia setup runs-on-pull-request --base <branch>

  Read a GitHub Actions workflow on stdin and print whether GitHub runs it for
  a pull request into <branch>: yes or no (exit 0), or "unknown: <why>" (exit 1).
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

const EVENT = 'pull_request';

/** Why the workflow's triggers cannot be told. */
class UnreadTriggerError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** The strings of a YAML value that is one string or a list of them. */
const toStrings = (value: unknown, name: string): string[] => {
  const items: unknown[] = Array.isArray(value) ? value : [value];
  const strings = items.filter(
    (item): item is string => typeof item === 'string' && item !== ''
  );

  if (strings.length === 0 || strings.length !== items.length) {
    throw new UnreadTriggerError(`its ${name} is not a list of names`);
  }

  return strings;
};

// One token of a GitHub branch filter: an escaped character, `**` with the
// slash it can stand for nothing with, `*`, a bracket group, or one character.
const PATTERN_TOKEN = /\\.|\*\*\/|\*\*|\*|\[[^[\]]+\]|./gsu;

const TOKEN_BODIES: Readonly<Partial<Record<string, string>>> = {
  '*': '[^/]*',
  '**': '.*',
  '**/': '(?:.*/)?',
  // GitHub gives these two their regular expression meaning.
  '+': '+',
  '?': '?',
};

const toBody = (token: string): string => {
  const body = Object.hasOwn(TOKEN_BODIES, token) && TOKEN_BODIES[token];

  if (typeof body === 'string') return body;

  if (token.length > 2 && token.startsWith('[')) return token;

  return token
    .replace(/^\\(?=.)/su, '')
    .replaceAll(/[\\^$.()|[\]{}/]/g, String.raw`\$&`);
};

const matches = (pattern: string, branch: string): boolean => {
  const body = (pattern.match(PATTERN_TOKEN) ?? []).map(toBody).join('');

  try {
    return new RegExp(`^(?:${body})$`, 'u').test(branch);
  } catch {
    throw new UnreadTriggerError(`its branch filter ${pattern} is not valid`);
  }
};

const passesBranchFilters = (
  filters: Record<string, unknown>,
  branch: string
): boolean => {
  const included = filters.branches;
  const ignored = filters['branches-ignore'];

  if (included !== undefined && ignored !== undefined) {
    throw new UnreadTriggerError(
      `its ${EVENT} event has both branches and branches-ignore`
    );
  }

  if (ignored !== undefined) {
    return !toStrings(ignored, `${EVENT} branches-ignore`).some((pattern) =>
      matches(pattern, branch)
    );
  }

  if (included === undefined) return true;

  // The last pattern that matches decides, and `!` excludes.
  const deciding = toStrings(included, `${EVENT} branches`).findLast(
    (pattern) => matches(pattern.replace(/^!/, ''), branch)
  );

  return deciding !== undefined && !deciding.startsWith('!');
};

/**
 * Whether GitHub starts the workflow for a pull request into `branch`. Throws
 * when the workflow does not say so in a form this understands.
 */
export const runsOnPullRequestInto = (
  workflow: string,
  branch: string
): boolean => {
  // Every scalar stays the text GitHub compares, so a branch named 1.0 does.
  const parsed = load(workflow, {schema: FAILSAFE_SCHEMA});
  const triggers = isRecord(parsed) ? parsed.on : undefined;

  if (!isRecord(triggers)) {
    return toStrings(triggers, '`on` block').includes(EVENT);
  }

  if (!Object.hasOwn(triggers, EVENT)) return false;

  const filters = triggers[EVENT];

  if (filters === '' || filters === 'null' || filters === '~') return true;

  if (!isRecord(filters)) {
    throw new UnreadTriggerError(`its ${EVENT} event is not a set of filters`);
  }

  return passesBranchFilters(filters, branch);
};

type RunOptions = {
  readStdin?: () => string;
};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  if (argv[0] !== undefined && HELP_TOKENS.has(argv[0])) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const flags = parseValueFlags(argv, {'--base': 'base'});
  const base = flags.ok ? flags.state.collected.base : undefined;

  if (base === undefined || base === '') {
    structuredError({
      code: 'invalid_arguments',
      message: flags.ok ? '--base <branch> is required' : flags.message,
      subcommand: SUBCOMMAND,
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const readStdin = options.readStdin ?? (() => readFileSync(0, 'utf8'));

  try {
    const isRun = runsOnPullRequestInto(readStdin(), base);

    process.stdout.write(isRun ? 'yes\n' : 'no\n');

    return EXIT_CODES.OK;
  } catch (error) {
    const reason =
      error instanceof UnreadTriggerError ?
        error.message
      : 'it is not valid YAML';

    process.stdout.write(`unknown: ${reason}\n`);

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }
};
