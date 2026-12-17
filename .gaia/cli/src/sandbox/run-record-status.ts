import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {resolveMainWorktreeRoot} from '../util/main-root.js';
import {CAPABILITIES} from './capability.js';
import type {Capability} from './capability.js';
import {buildFlags, failInvalid, HELP_TOKENS, tokenize} from './flags.js';
import type {FlagSpec, RunOptions} from './flags.js';
import {
  readSandboxMarker,
  SANDBOX_OUTCOMES,
  writeSandboxMarker,
} from './marker.js';
import type {SandboxOutcome} from './marker.js';

const RECORD_HELP_TEXT = `Usage: gaia sandbox record --outcome <enabled|declined|incapable>
       --capability <ready|needs-deps|unsupported>

  Write the per-machine marker only (no settings file write). Used for the
  declined/incapable outcomes; 'enabled' is normally recorded by \`apply\`.
`;

const RECORD_FLAG_SPECS: readonly FlagSpec[] = [
  {
    allowed: SANDBOX_OUTCOMES,
    flag: '--outcome',
    key: 'outcome',
    kind: 'enum',
    required: true,
  },
  {
    allowed: CAPABILITIES,
    flag: '--capability',
    key: 'capability',
    kind: 'enum',
    required: true,
  },
];

export const runRecord = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const [first] = argv;

  if (first !== undefined && HELP_TOKENS.has(first)) {
    process.stdout.write(RECORD_HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const tokens = tokenize(argv);

  if (!tokens.ok) return failInvalid('sandbox record', tokens.message);

  const built = buildFlags(tokens.provided, RECORD_FLAG_SPECS);

  if (!built.ok) return failInvalid('sandbox record', built.message);

  const outcome = built.value.outcome as SandboxOutcome;
  const capability = built.value.capability as Capability;

  let repoRoot: string;

  try {
    repoRoot = resolveMainWorktreeRoot(options.cwd ?? process.cwd());
  } catch (error) {
    structuredError({
      code: 'not_a_git_repo',
      message: `gaia sandbox record must run inside a git repository: ${error instanceof Error ? error.message : String(error)}`,
      subcommand: 'sandbox record',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const nowDate = (options.now ?? (() => new Date()))();
  writeSandboxMarker(repoRoot, {
    capability,
    outcome,
    resolved_at: nowDate.toISOString(),
    version: 1,
  });

  process.stdout.write(
    `${JSON.stringify({capability, code: 'sandbox_recorded', outcome})}\n`
  );

  return EXIT_CODES.OK;
};

type StatusOutput = {
  capability?: Capability;
  outcome?: SandboxOutcome;
  resolved: boolean;
  resolved_at?: string;
};

const STATUS_HELP_TEXT = `Usage: gaia sandbox status [--json]

  Print the per-machine sandbox resolution marker. {resolved: false} when no
  decision has been recorded yet.
`;

const printStatusHuman = (output: StatusOutput): void => {
  if (!output.resolved) {
    process.stdout.write('No sandbox decision recorded yet.\n');

    return;
  }

  process.stdout.write(
    `outcome: ${String(output.outcome)}\n` +
      `capability: ${String(output.capability)}\n` +
      `resolved_at: ${String(output.resolved_at)}\n`
  );
};

export const runStatus = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const [first] = argv;

  if (first !== undefined && HELP_TOKENS.has(first)) {
    process.stdout.write(STATUS_HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const tokens = tokenize(argv);

  if (!tokens.ok) return failInvalid('sandbox status', tokens.message);

  const built = buildFlags(tokens.provided, []);

  if (!built.ok) return failInvalid('sandbox status', built.message);

  let repoRoot: string;

  try {
    repoRoot = resolveMainWorktreeRoot(options.cwd ?? process.cwd());
  } catch (error) {
    structuredError({
      code: 'not_a_git_repo',
      message: `gaia sandbox status must run inside a git repository: ${error instanceof Error ? error.message : String(error)}`,
      subcommand: 'sandbox status',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  let marker;

  try {
    marker = readSandboxMarker(repoRoot);
  } catch (error) {
    structuredError({
      code: 'marker_malformed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'sandbox status',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const output: StatusOutput =
    marker === null ?
      {resolved: false}
    : {
        capability: marker.capability,
        outcome: marker.outcome,
        resolved: true,
        resolved_at: marker.resolved_at,
      };

  if (tokens.json) {
    process.stdout.write(`${JSON.stringify(output)}\n`);
  } else {
    printStatusHuman(output);
  }

  return EXIT_CODES.OK;
};
