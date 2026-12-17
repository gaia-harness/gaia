export const DEFAULT_FRAME_BUDGET_MS = 16;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

export type ParsedArgs =
  | {code: string; kind: 'error'; message: string}
  | {filePath: string; frameBudgetMs: number; kind: 'ok'}
  | {kind: 'help'};

type AppliedFrameBudget = {frameBudgetMs: number; kind: 'budget'};

const applyFrameBudgetToken = (
  argv: readonly string[],
  index: number
): AppliedFrameBudget | ParsedArgs => {
  if (index + 1 >= argv.length) {
    return {
      code: 'invalid_arguments',
      kind: 'error',
      message: '--frame-budget-ms requires a positive number, got: undefined',
    };
  }

  const value = argv[index + 1];
  const parsed = Number(value);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return {
      code: 'invalid_arguments',
      kind: 'error',
      message: `--frame-budget-ms requires a positive number, got: ${value}`,
    };
  }

  return {frameBudgetMs: parsed, kind: 'budget'};
};

type ApplyTokenArgs = {
  argv: readonly string[];
  index: number;
  state: ArgumentParseState;
  token: string;
};

type ArgumentParseState = {
  filePath: string | undefined;
  frameBudgetMs: number;
};

const applyToken = (args: ApplyTokenArgs): ParsedArgs | {nextIndex: number} => {
  const {argv, index, state, token} = args;

  if (HELP_TOKENS.has(token)) return {kind: 'help'};

  if (token === '--frame-budget-ms') {
    const applied = applyFrameBudgetToken(argv, index);

    if (applied.kind !== 'budget') return applied;
    state.frameBudgetMs = applied.frameBudgetMs;

    return {nextIndex: index + 2};
  }

  if (token.startsWith('--')) {
    return {
      code: 'invalid_arguments',
      kind: 'error',
      message: `unknown flag: ${token}`,
    };
  }

  if (state.filePath === undefined) {
    state.filePath = token;

    return {nextIndex: index + 1};
  }

  return {
    code: 'invalid_arguments',
    kind: 'error',
    message: `unexpected argument: ${token}`,
  };
};

export const parseArgs = (argv: readonly string[]): ParsedArgs => {
  const state: ArgumentParseState = {
    filePath: undefined,
    frameBudgetMs: DEFAULT_FRAME_BUDGET_MS,
  };
  let index = 0;

  while (index < argv.length) {
    const token = argv[index];

    if (token === undefined) {
      index += 1;
    } else {
      const outcome = applyToken({argv, index, state, token});

      if (!('nextIndex' in outcome)) return outcome;
      index = outcome.nextIndex;
    }
  }

  if (state.filePath === undefined) {
    return {
      code: 'invalid_arguments',
      kind: 'error',
      message: 'missing required <raw.json> path',
    };
  }

  return {
    filePath: state.filePath,
    frameBudgetMs: state.frameBudgetMs,
    kind: 'ok',
  };
};
