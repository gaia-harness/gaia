import {LABEL_AUDIENCES, LABEL_FEATURES} from '../schemas/labels.js';
import type {LabelAudience, LabelFeature} from '../schemas/labels.js';
import {structuredError} from '../stderr.js';
import {lookupOwn, takeNonFlagValue} from '../util/argv.js';
import type {SyncFlags} from './sync-types.js';

export const EXIT_USAGE = 2;

export type ParsedArgs = {
  audience: LabelAudience | undefined;
  dryRun: boolean;
  features: LabelFeature[];
  flags: SyncFlags;
  json: boolean;
  repo: string | undefined;
  repoRoot: string | undefined;
};

const BOOLEAN_SETTERS: Readonly<
  Partial<Record<string, (parsed: ParsedArgs) => void>>
> = {
  '--adopt': (parsed) => {
    parsed.flags.adopt = true;
  },
  '--adopt-palette': (parsed) => {
    parsed.flags.adoptPalette = true;
  },
  '--dry-run': (parsed) => {
    parsed.dryRun = true;
  },
  '--enforce-blocked': (parsed) => {
    parsed.flags.enforceBlocked = true;
  },
  '--json': (parsed) => {
    parsed.json = true;
  },
  '--prune-deprecated': (parsed) => {
    parsed.flags.pruneDeprecated = true;
  },
};

const VALUED_FLAGS = new Set([
  '--audience',
  '--feature',
  '--repo',
  '--repo-root',
]);

const isAudience = (value: string): value is LabelAudience =>
  (LABEL_AUDIENCES as readonly string[]).includes(value);

const isFeature = (value: string): value is LabelFeature =>
  (LABEL_FEATURES as readonly string[]).includes(value);

/** Applies a `--flag value` pair, returning a usage message when invalid. */
const applyValued = (
  parsed: ParsedArgs,
  token: string,
  value: string
): null | string => {
  if (token === '--repo') {
    parsed.repo = value;
  } else if (token === '--repo-root') {
    parsed.repoRoot = value;
  } else if (token === '--audience') {
    if (!isAudience(value)) {
      return `--audience must be one of: ${LABEL_AUDIENCES.join(', ')}`;
    }
    parsed.audience = value;
  } else {
    if (!isFeature(value)) {
      return `--feature must be one of: ${LABEL_FEATURES.join(', ')}`;
    }
    parsed.features.push(value);
  }

  return null;
};

const usageError = (message: string): {code: number} => {
  structuredError({
    code: 'invalid_arguments',
    message,
    subcommand: 'labels sync',
  });

  return {code: EXIT_USAGE};
};

export const parseArgs = (
  argv: readonly string[]
): ParsedArgs | {code: number} => {
  const parsed: ParsedArgs = {
    audience: undefined,
    dryRun: false,
    features: [],
    flags: {
      adopt: false,
      adoptPalette: false,
      enforceBlocked: false,
      pruneDeprecated: false,
    },
    json: false,
    repo: undefined,
    repoRoot: undefined,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? '';
    const setter = lookupOwn(BOOLEAN_SETTERS, token);

    if (setter !== undefined) {
      setter(parsed);
    } else if (VALUED_FLAGS.has(token)) {
      const taken = takeNonFlagValue(argv, index + 1, token);

      if (!taken.ok) return usageError(taken.message);
      index += 1;

      const problem = applyValued(parsed, token, taken.value);

      if (problem !== null) return usageError(problem);
    } else {
      return usageError(`unknown argument: ${token}`);
    }
  }

  return parsed;
};
