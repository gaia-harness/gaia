import path from 'node:path';
import {parseValueFlags} from '../util/parse-value-flags.js';
import {resolveRepoRoot} from '../util/repo-root.js';

const FLAGS = {'--base': 'base', '--pr': 'pr', '--root': 'root'} as const;

const SPECIALIST_FLAG = '--specialist';
const LOOP_FLAG = '--loop';
const PROGRESS_FLAG = '--progress';
const KEEP_TEMP_FLAG = '--keep-temp';
const WORDING_FLAG = '--wording';
const SWITCHES = new Set([
  KEEP_TEMP_FLAG,
  LOOP_FLAG,
  PROGRESS_FLAG,
  SPECIALIST_FLAG,
  WORDING_FLAG,
]);

// The rules `--pr` and `--root` share across the audit's subcommands.
const checkPullRequestAndRoot = (
  {pr, root}: {pr?: string; root?: string},
  currentDirectory: string
): {message: string; ok: false} | {ok: true; pr: number; root: string} => {
  if (pr === undefined || !/^[1-9]\d{0,9}$/.test(pr)) {
    return {message: '--pr needs a PR number', ok: false};
  }

  if (root !== undefined && !path.isAbsolute(root)) {
    return {message: '--root needs an absolute path', ok: false};
  }

  return {
    ok: true,
    pr: Number(pr),
    root: root ?? resolveRepoRoot(currentDirectory),
  };
};

/** Parses `specialist-question --pr <n> [--root <dir>] [--answer yes|no]`. */
export const parseSpecialistQuestionArguments = (
  argv: readonly string[],
  currentDirectory: string
):
  | {message: string; ok: false}
  | {ok: true; value: {answer?: 'no' | 'yes'; pr: number; root: string}} => {
  const parsed = parseValueFlags(argv, {
    '--answer': 'answer',
    '--pr': 'pr',
    '--root': 'root',
  });

  if (!parsed.ok) return parsed;
  if (parsed.state.json) return {message: 'unknown flag: --json', ok: false};

  const {answer, ...shared} = parsed.state.collected;

  if (answer !== undefined && answer !== 'yes' && answer !== 'no') {
    return {message: '--answer needs yes or no', ok: false};
  }

  const checked = checkPullRequestAndRoot(shared, currentDirectory);

  if (!checked.ok) return checked;

  return {
    ok: true,
    value: {
      ...(answer === undefined ? {} : {answer}),
      pr: checked.pr,
      root: checked.root,
    },
  };
};

/** Parses `runs --pr <n> [--root <dir>]`. */
export const parseRunsArguments = (
  argv: readonly string[],
  currentDirectory: string
): ReturnType<typeof checkPullRequestAndRoot> => {
  const parsed = parseValueFlags(argv, {'--pr': 'pr', '--root': 'root'});

  if (!parsed.ok) return parsed;
  if (parsed.state.json) return {message: 'unknown flag: --json', ok: false};

  return checkPullRequestAndRoot(parsed.state.collected, currentDirectory);
};

/** Parses `run --pr <n> [--root <dir>] [--base <branch>] [--specialist | --loop] [--wording] [--progress] [--keep-temp]`. */
export const parseAuditArguments = (
  argv: readonly string[],
  currentDirectory: string
):
  | {message: string; ok: false}
  | {
      ok: true;
      value: {
        baseBranch?: string;
        isKeepTemp: boolean;
        isLoop: boolean;
        isProgress: boolean;
        isSpecialist: boolean;
        isWordingAsked: boolean;
        pr: number;
        root: string;
      };
    } => {
  if (argv[0] !== 'run') return {message: 'expected `run`', ok: false};

  const rest = argv.slice(1);
  const parsed = parseValueFlags(
    rest.filter((argument) => !SWITCHES.has(argument)),
    FLAGS
  );

  if (!parsed.ok) return parsed;
  if (parsed.state.json) return {message: 'unknown flag: --json', ok: false};

  const {base, pr, root} = parsed.state.collected;

  const checked = checkPullRequestAndRoot({pr, root}, currentDirectory);

  if (!checked.ok) return checked;

  // The loop already runs every stage the specialist route runs.
  if (rest.includes(LOOP_FLAG) && rest.includes(SPECIALIST_FLAG)) {
    return {message: '--loop and --specialist cannot be combined', ok: false};
  }

  return {
    ok: true,
    value: {
      ...(base === undefined ? {} : {baseBranch: base}),
      isKeepTemp: rest.includes(KEEP_TEMP_FLAG),
      isLoop: rest.includes(LOOP_FLAG),
      isProgress: rest.includes(PROGRESS_FLAG),
      isSpecialist: rest.includes(SPECIALIST_FLAG),
      isWordingAsked: rest.includes(WORDING_FLAG),
      pr: checked.pr,
      root: checked.root,
    },
  };
};
