/**
 * `gaia-maintainer release manifest` CLI: flag grammar. Argv parsing,
 * flag-combination validation, and the `--help` / usage text.
 *
 * Consumed by `manifest-cli.ts`, which owns the check/emit execution behind
 * the flags this module parses.
 */
import {lookupOwn, takeValue} from '../util/argv.js';
import type {WithholdAnswer} from './manifest-answers.js';

export const HELP_TEXT = `Usage: gaia-maintainer release manifest [--out <path>] [--stdout]
                                       [--ship <path>]...
                                       [--withhold <path> --category <N> --reason <text>]...
                                       [--withdraw <path> --category <N> --reason <text>]...
                                       [--allow-undecided]
       gaia-maintainer release manifest --check [--json]

  Regenerate .gaia/manifest.json. Walks git ls-files, subtracts
  release-exclude patterns, adopter-owned sentinels, scaffold-only files and
  generated package settings, classifies the remainder, and writes a sorted
  JSON manifest.

  Refuses, in every output mode, to produce a manifest while any file that
  would newly ship lacks an explicit answer. Answer each one with --ship or
  --withhold, or waive the accounting with --allow-undecided.

  Flags:
    --ship <path>      Answer <path> as shipping. Repeatable.
    --withhold <path>  Answer <path> as withheld: appends it to
                       .gaia/release-exclude. Repeatable. Each --withhold
                       must be closed by exactly one --category and exactly
                       one --reason before the next one.
    --withdraw <path>  Stop shipping <path>, which the committed manifest
                       already lists: appends it to .gaia/release-exclude
                       and drops it from the manifest. Repeatable, closed by
                       --category and --reason exactly like --withhold.
                       Never answers a newly-shipping file.
    --category <N>     Numbered release-exclude category the open --withhold
                       or --withdraw is filed under.
    --reason <text>    One-line rationale, written as the comment directly
                       above the withheld or withdrawn path.
    --allow-undecided  Waive the answer requirement; every unanswered file
                       ships. The escape hatch for bootstrapping a manifest
                       and for unattended regeneration.
    --out <path>       Override output path (default: .gaia/manifest.json).
    --stdout           Print manifest JSON to stdout instead of writing the file.
    --check            Verify the committed manifest matches what the
                       classifier would produce against the current source.
                       Exits non-zero on drift. Read-only: incompatible with
                       every flag above.
    --json             (with --check) Emit a structured JSON drift report.

  Exit codes:
    0  success / check clean
    1  unanswered or invalid answers / user-correctable error / check found
       drift
    2  unexpected (filesystem / git failure)
`;

export const HELP_TOKENS = new Set(['--help', '-h', 'help']);

export type FlagParseResult = FlagParseFailure | FlagParseSuccess;

type FlagParseFailure = {
  message: string;
  ok: false;
};

type FlagParseSuccess = {
  flags: Flags;
  ok: true;
};

type Flags = {
  allowUndecided: boolean;
  check: boolean;
  json: boolean;
  outPath: string | undefined;
  ships: string[];
  stdout: boolean;
  withdraws: WithholdAnswer[];
  withholds: WithholdAnswer[];
};

/**
 * A `--withhold <path>` or `--withdraw <path>` that has not yet been closed by
 * its `--category` and `--reason`. The next `--withhold` or `--withdraw`, or
 * the end of argv, closes it.
 */
type PendingBoundaryAnswer = {
  category: number | undefined;
  flag: '--withdraw' | '--withhold';
  path: string;
  reason: string | undefined;
};

/** Returns an error message, or `undefined` once the record is banked. */
const closeBoundaryAnswer = (state: ParseState): string | undefined => {
  const {pending, withdraws, withholds} = state;

  if (pending === undefined) return undefined;

  if (pending.category === undefined)
    return `${pending.flag} ${pending.path} requires a --category`;

  if (pending.reason === undefined)
    return `${pending.flag} ${pending.path} requires a --reason`;

  const records = {'--withdraw': withdraws, '--withhold': withholds}[
    pending.flag
  ];
  records.push({
    category: pending.category,
    path: pending.path,
    reason: pending.reason,
  });

  return undefined;
};

/** Accumulator threaded through the flag handlers below. */
type ParseState = {
  allowUndecided: boolean;
  check: boolean;
  json: boolean;
  outPath: string | undefined;
  pending: PendingBoundaryAnswer | undefined;
  ships: string[];
  stdout: boolean;
  withdraws: WithholdAnswer[];
  withholds: WithholdAnswer[];
};

/** Each returns an error message, or `undefined` on success. */
type ValueFlagHandler = (
  state: ParseState,
  value: string
) => string | undefined;

const applyCategory: ValueFlagHandler = (state, value) => {
  if (state.pending === undefined)
    return '--category requires a preceding --withhold or --withdraw';

  if (state.pending.category !== undefined)
    return `${state.pending.flag} ${state.pending.path} carries more than one --category`;

  if (!/^\d+$/.test(value) || Number(value) === 0)
    return `--category must be a positive integer, got: ${value}`;

  state.pending.category = Number(value);

  return undefined;
};

const applyReason: ValueFlagHandler = (state, value) => {
  if (state.pending === undefined)
    return '--reason requires a preceding --withhold or --withdraw';

  if (state.pending.reason !== undefined)
    return `${state.pending.flag} ${state.pending.path} carries more than one --reason`;

  state.pending.reason = value;

  return undefined;
};

const openPending =
  (flag: PendingBoundaryAnswer['flag']): ValueFlagHandler =>
  (state, value) => {
    const closeError = closeBoundaryAnswer(state);

    if (closeError !== undefined) return closeError;

    state.pending = {category: undefined, flag, path: value, reason: undefined};

    return undefined;
  };

const VALUE_FLAGS: Readonly<Partial<Record<string, ValueFlagHandler>>> = {
  '--category': applyCategory,
  '--out': (state, value) => {
    state.outPath = value;

    return undefined;
  },
  '--reason': applyReason,
  '--ship': (state, value) => {
    state.ships.push(value);

    return undefined;
  },
  '--withdraw': openPending('--withdraw'),
  '--withhold': openPending('--withhold'),
};

const BARE_FLAGS: Readonly<
  Partial<Record<string, (state: ParseState) => void>>
> = {
  '--allow-undecided': (state) => {
    state.allowUndecided = true;
  },
  '--check': (state) => {
    state.check = true;
  },
  '--json': (state) => {
    state.json = true;
  },
  '--stdout': (state) => {
    state.stdout = true;
  },
};

const validateFlagCombination = (state: ParseState): FlagParseResult => {
  const {
    allowUndecided,
    check,
    json,
    outPath,
    ships,
    stdout,
    withdraws,
    withholds,
  } = state;
  const hasAnswers =
    allowUndecided ||
    ships.length > 0 ||
    withholds.length > 0 ||
    withdraws.length > 0;

  // `--check` stays read-only: it answers nothing and writes nothing.
  if (check && (outPath !== undefined || stdout || hasAnswers)) {
    return {
      message:
        '--check is incompatible with --out / --stdout / --ship / --withhold / --withdraw / --allow-undecided',
      ok: false,
    };
  }

  if (!check && json) {
    return {message: '--json requires --check', ok: false};
  }

  return {
    flags: {
      allowUndecided,
      check,
      json,
      outPath,
      ships,
      stdout,
      withdraws,
      withholds,
    },
    ok: true,
  };
};

type ApplyFlagTokenArgs = {
  argv: readonly string[];
  index: number;
  state: ParseState;
  token: string;
};

const applyFlagToken = (
  args: ApplyFlagTokenArgs
): FlagParseFailure | {nextIndex: number} => {
  const {argv, index, state, token} = args;
  const bare = lookupOwn(BARE_FLAGS, token);
  const valued = lookupOwn(VALUE_FLAGS, token);

  if (bare !== undefined) {
    bare(state);

    return {nextIndex: index + 1};
  }

  if (valued === undefined) {
    return {message: `unknown flag: ${token}`, ok: false};
  }

  const taken = takeValue(argv, index + 1, token);

  if (!taken.ok) return taken;

  const error = valued(state, taken.value);

  if (error !== undefined) return {message: error, ok: false};

  return {nextIndex: index + 2};
};

export const parseFlags = (argv: readonly string[]): FlagParseResult => {
  const state: ParseState = {
    allowUndecided: false,
    check: false,
    json: false,
    outPath: undefined,
    pending: undefined,
    ships: [],
    stdout: false,
    withdraws: [],
    withholds: [],
  };
  let index = 0;

  while (index < argv.length) {
    const token = argv[index];

    if (token === undefined) {
      index += 1;
    } else {
      const outcome = applyFlagToken({argv, index, state, token});

      if (!('nextIndex' in outcome)) return outcome;
      index = outcome.nextIndex;
    }
  }

  // The last `--withhold` or `--withdraw` is closed by the end of argv rather
  // than by a following one.
  const closeError = closeBoundaryAnswer(state);

  if (closeError !== undefined) return {message: closeError, ok: false};

  return validateFlagCombination(state);
};
