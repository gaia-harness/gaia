/**
 * `gaia sandbox` subcommand router (tier two: per-machine enablement).
 *
 * `/setup-gaia` (task-setup-gaia-prose) shells these verbs to classify the
 * machine's sandbox capability, resolve the developer's decision, write the
 * real `sandbox.enabled` to the gitignored `.claude/settings.local.json`,
 * seed a minimal starter config, and persist the per-machine resolution
 * marker at `.gaia/local/sandbox.json`. This module owns only the
 * injectable units and their CLI surface; it does not touch any slash
 * command or `setup/util/state-file.ts`'s `SETUP_STEPS`.
 *
 * Object-map dispatch (no `switch`) per the project's lint rules.
 */
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {lookupOwn} from '../util/argv.js';
import {HELP_TOKENS} from './flags.js';
import type {RunOptions} from './flags.js';
import {runApply} from './run-apply.js';
import {runDetect} from './run-detect.js';
import {runRecord, runStatus} from './run-record-status.js';

const HELP_TEXT = `Usage: gaia sandbox <subcommand> [args]

  detect [--platform <darwin|linux|win32>] [--wsl <none|wsl1|wsl2>]
         [--has-bwrap <true|false>] [--has-socat <true|false>] [--json]
  apply --registry <value> --docker-present <true|false>
        [--settings-path <path>] [--capability <ready|needs-deps|unsupported>]
  record --outcome <enabled|declined|incapable>
         --capability <ready|needs-deps|unsupported>
  status [--json]
`;

type Handler = (argv: readonly string[], options: RunOptions) => number;

const SUBCOMMAND_HANDLERS: Readonly<Partial<Record<string, Handler>>> = {
  apply: runApply,
  detect: runDetect,
  record: runRecord,
  status: runStatus,
};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const subcommand = argv[0];
  const rest = argv.slice(1);

  if (subcommand === undefined || HELP_TOKENS.has(subcommand)) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const handler = lookupOwn(SUBCOMMAND_HANDLERS, subcommand);

  if (handler === undefined) {
    structuredError({
      code: 'unknown_subcommand',
      subcommand: `sandbox ${subcommand}`,
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  return handler(rest, options);
};
