import {takeNonFlagValue} from '../util/argv.js';
import type {Severity} from './types.js';

type ParsedArguments = {
  base: string | undefined;
  configPath: string | undefined;
  enforce: string[];
  failOn: Severity;
  only: string[];
  root: string | undefined;
  scope: 'adopter' | 'all';
};

type ParseResult =
  {message: string; ok: false} | {ok: true; options: ParsedArguments};

const VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--base',
  '--config',
  '--enforce',
  '--fail-on',
  '--only',
  '--root',
  '--scope',
]);

/** Stores one flag's value; returns the message when the value is not allowed. */
const applyFlag = (
  options: ParsedArguments,
  flag: string,
  value: string
): string | undefined => {
  if (flag === '--base') options.base = value;
  else if (flag === '--config') options.configPath = value;
  else if (flag === '--enforce') options.enforce.push(value);
  else if (flag === '--only') options.only.push(value);
  else if (flag === '--root') options.root = value;
  else if (flag === '--fail-on') {
    if (!['error', 'info', 'warning'].includes(value)) {
      return '--fail-on must be error, warning or info';
    }
    options.failOn = value as Severity;
  } else if (value === 'adopter' || value === 'all') options.scope = value;
  else return '--scope must be adopter or all';

  return undefined;
};

export const parseArguments = (args: readonly string[]): ParseResult => {
  const options: ParsedArguments = {
    base: undefined,
    configPath: undefined,
    enforce: [],
    failOn: 'error',
    only: [],
    root: undefined,
    scope: 'adopter',
  };
  let index = 0;

  while (index < args.length) {
    const flag = args[index] ?? '';

    index += 1;

    // `--json` is accepted for symmetry with the other subcommands; JSON is the
    // only output format.
    if (flag !== '--json') {
      if (!VALUE_FLAGS.has(flag)) {
        return {message: `unknown argument: ${flag}`, ok: false};
      }

      const taken = takeNonFlagValue(args, index, flag);

      if (!taken.ok) return {message: taken.message, ok: false};
      index += 1;

      const problem = applyFlag(options, flag, taken.value);

      if (problem !== undefined) return {message: problem, ok: false};
    }
  }

  return {ok: true, options};
};
