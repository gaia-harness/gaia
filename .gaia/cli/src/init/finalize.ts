/**
 * `pnpm install` is intentionally NOT performed here; it is a side effect
 * handled by the orchestrating skill before the CLI runs. The adoption ping
 * is likewise not sent here; the `/gaia-init` command's "Send the adoption
 * ping" section sends it via `gaia ping --event init` (see `../ping/index.ts`)
 * after this handler returns.
 */
import {existsSync, rmSync} from 'node:fs';
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {
  markStepCompleted,
  readState,
  STATE_FILE_RELATIVE,
  STEP_ORDER,
} from './util/state.js';

const HELP_TEXT = `Usage: gaia init finalize

  Final cleanup steps for /gaia-init: delete the .claude/skills/gaia-init
  folder so init cannot be run a second time, then delete
  .gaia/init-state.json once every earlier step is recorded complete.
  While a step is still incomplete the state file stays, so
  \`gaia init resume\` can skip the steps already done.

  Exit codes:
    0  success (no stdout)
    1  user-correctable error (unknown flag)
    2  unexpected (filesystem failure)
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);
const UNEXPECTED_EXIT = 2;
const STEP_NAME = 'finalize';

const INIT_SKILL_DIRECTORY = '.claude/skills/gaia-init';

const removeIfPresent = (cwd: string, relative: string): void => {
  const absolute = path.join(cwd, relative);

  if (existsSync(absolute)) {
    rmSync(absolute, {force: true, recursive: true});
  }
};

type RunOptions = {
  cwd?: string;
};

export const run = async (
  argv: readonly string[],
  options: RunOptions = {}
): Promise<number> => {
  const [first] = argv;

  if (first !== undefined && HELP_TOKENS.has(first)) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  // No flags; but reject any tokens to keep the surface small.
  if (argv.length > 0) {
    structuredError({
      code: 'invalid_arguments',
      message: `unknown flag: ${argv[0]}`,
      subcommand: 'init finalize',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const cwd = options.cwd ?? process.cwd();

  try {
    removeIfPresent(cwd, INIT_SKILL_DIRECTORY);
  } catch (error) {
    structuredError({
      code: 'finalize_failed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'init finalize',
    });

    return UNEXPECTED_EXIT;
  }

  try {
    markStepCompleted(cwd, STEP_NAME);
    const {completed_steps: completedSteps} = readState(cwd);

    // The resume cursor is machine-local and a finished init has nothing left
    // to resume, so leaving it behind only invites a `git add -A` to commit it.
    if (STEP_ORDER.every((step) => completedSteps.includes(step))) {
      removeIfPresent(cwd, STATE_FILE_RELATIVE);
    }
  } catch (error) {
    structuredError({
      code: 'state_write_failed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'init finalize',
    });

    return UNEXPECTED_EXIT;
  }

  return EXIT_CODES.OK;
};
