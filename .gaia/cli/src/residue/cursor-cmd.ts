/**
 * `gaia residue-cursor advance --token T | clear`
 *
 * The resumable per-run cursor (RD-005): `advance` records the coordinate the
 * skill just confirmed a disposition for, so a later `residue-tally` run
 * resumes after it rather than re-emitting it. `advance` only accepts a
 * well-formed token: `decodeToken` re-validates the decoded path
 * and line, so a malformed or path-traversal token is refused rather than
 * written to disk.
 */
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {clearCursor, writeCursor} from './cache.js';
import {decodeToken} from './token.js';

const HELP_TEXT = `Usage: gaia residue-cursor <advance|clear> [args]

  advance --token T    Record T's decoded coordinate as the cursor.
  clear                Remove the cursor file.
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

type RunOptions = {cwd?: string; now?: () => Date};

const resolveRoot = (cwd: string): string => {
  try {
    return resolveRepoRoot(cwd);
  } catch {
    return cwd;
  }
};

const handleAdvance = (
  argv: readonly string[],
  repoRoot: string,
  now: Date
): number => {
  let token: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--token') {
      token = argv[index + 1];
      index += 1;
    }
  }

  if (token === undefined) {
    structuredError({
      code: 'invalid_arguments',
      message: 'residue-cursor advance requires --token T',
      subcommand: 'residue-cursor advance',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const decoded = decodeToken(token);

  if (!decoded.ok) {
    structuredError({
      code: 'invalid_token',
      message: decoded.reason,
      subcommand: 'residue-cursor advance',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  writeCursor(repoRoot, {...decoded.value, written_at: now.toISOString()});

  return EXIT_CODES.OK;
};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const [sub, ...rest] = argv;
  const repoRoot = resolveRoot(options.cwd ?? process.cwd());

  if (sub === undefined || HELP_TOKENS.has(sub)) {
    process.stdout.write(HELP_TEXT);

    return sub === undefined ? EXIT_CODES.UNKNOWN_SUBCOMMAND : EXIT_CODES.OK;
  }

  if (sub === 'advance') {
    return handleAdvance(rest, repoRoot, (options.now ?? (() => new Date()))());
  }

  if (sub === 'clear') {
    clearCursor(repoRoot);

    return EXIT_CODES.OK;
  }

  structuredError({
    code: 'unknown_subcommand',
    message: `unknown residue-cursor subcommand: ${sub}`,
    subcommand: 'residue-cursor',
  });

  return EXIT_CODES.UNKNOWN_SUBCOMMAND;
};
