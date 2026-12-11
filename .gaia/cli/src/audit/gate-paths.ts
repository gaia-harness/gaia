/**
 * `gaia audit gate-paths`: the Quality Gate's Quick check. Reads changed
 * paths on stdin, NUL-separated when stdin holds a NUL (`git diff -z`, where a
 * path may itself contain a newline) and newline-separated otherwise, and
 * prints the ones GATE_PATH_PATTERN matches, one per line.
 *
 * Exit: 0 a path matched (run the gate), 40 none matched (skip it), 2 usage
 * or an unreadable stdin. Only 40 skips the gate: 1 is what Node and the CLI
 * router exit with on a crash, so the skip code is one neither emits.
 */
import {readFileSync} from 'node:fs';
import {structuredError} from '../stderr.js';
import {selectGatePaths} from './gate-path-pattern.js';

/** The exit codes the Quality Gate's Quick check reads. */
export const GATE_PATHS_EXIT = {error: 2, match: 0, noMatch: 40} as const;

type GatePathsIo = {
  readStdin: () => string;
  write: (text: string) => void;
};

const realIo: GatePathsIo = {
  readStdin: () => readFileSync(0, 'utf8'),
  write: (text) => {
    process.stdout.write(text);
  },
};

/** Filters stdin's paths to the gate-affecting ones; returns the exit code. */
export const runGatePaths = (
  args: readonly string[],
  io: GatePathsIo = realIo
): number => {
  if (args.length > 0) {
    structuredError({
      code: 'invalid_arguments',
      message: `gate-paths takes no arguments, got: ${args.join(' ')}`,
    });

    return GATE_PATHS_EXIT.error;
  }

  let input: string;

  try {
    input = io.readStdin();
  } catch (error: unknown) {
    structuredError({
      code: 'stdin_unreadable',
      message: error instanceof Error ? error.message : String(error),
    });

    return GATE_PATHS_EXIT.error;
  }

  const selected = selectGatePaths(
    input.split(input.includes('\0') ? '\0' : '\n')
  );

  if (selected.length === 0) return GATE_PATHS_EXIT.noMatch;

  io.write(`${selected.join('\n')}\n`);

  return GATE_PATHS_EXIT.match;
};
