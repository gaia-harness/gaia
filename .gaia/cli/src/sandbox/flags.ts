import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {takeNonFlagValue} from '../util/argv.js';

export const HELP_TOKENS = new Set(['--help', '-h', 'help']);

export type RunOptions = {
  cwd?: string;
  now?: () => Date;
};

export const failInvalid = (subcommand: string, message: string): number => {
  structuredError({code: 'invalid_arguments', message, subcommand});

  return EXIT_CODES.INVALID_ARGUMENTS;
};

/**
 * Generic `--flag value` tokenizer shared by every sandbox verb (mirrors
 * `ping/index.ts`'s `parseArgvTokens`): collects raw `--flag value` pairs
 * into a map plus a `--json` boolean, with no per-flag-name knowledge. Each
 * verb's `FlagSpec[]` (via `buildFlags`) supplies the actual validation, so
 * this loop stays flat regardless of how many flags a verb accepts.
 */
type TokenizeResult =
  | {json: boolean; ok: true; provided: Map<string, string>}
  | {message: string; ok: false};

export const tokenize = (argv: readonly string[]): TokenizeResult => {
  const provided = new Map<string, string>();
  let json = false;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];

    if (token === '--json') {
      json = true;
    } else if (token !== undefined) {
      const taken = takeNonFlagValue(argv, index + 1, token);

      if (!taken.ok) return taken;
      provided.set(token, taken.value);
      index += 1;
    }
  }

  return {json, ok: true, provided};
};

export type FlagSpec = {
  allowed?: readonly string[];
  flag: string;
  key: string;
  kind: 'boolean' | 'enum' | 'string';
  required?: boolean;
};

type BuildResult =
  {message: string; ok: false} | {ok: true; value: Record<string, FlagValue>};

type FlagValue = boolean | string;

/** Validate + convert the tokenized flags against a verb's `FlagSpec[]`. */
export const buildFlags = (
  provided: ReadonlyMap<string, string>,
  specs: readonly FlagSpec[]
): BuildResult => {
  const value: Record<string, FlagValue> = {};

  for (const [flag, raw] of provided) {
    const spec = specs.find((candidate) => candidate.flag === flag);

    if (spec === undefined) {
      return {message: `unknown flag: ${flag}`, ok: false};
    }

    if (spec.kind === 'boolean' && raw !== 'true' && raw !== 'false') {
      return {message: `${flag} must be true or false`, ok: false};
    }

    if (spec.kind === 'enum' && !(spec.allowed ?? []).includes(raw)) {
      return {
        message: `${flag} must be one of: ${(spec.allowed ?? []).join(', ')}`,
        ok: false,
      };
    }

    value[spec.key] = spec.kind === 'boolean' ? raw === 'true' : raw;
  }

  const missing = specs.find(
    (spec) => spec.required === true && !(spec.key in value)
  );

  return missing === undefined ?
      {ok: true, value}
    : {message: `${missing.flag} is required`, ok: false};
};
