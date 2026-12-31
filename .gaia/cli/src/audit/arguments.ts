import path from 'node:path';
import {parseValueFlags} from '../util/parse-value-flags.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {AFTER_STOP_FLAG} from './stop-rule.js';

const FLAGS = {'--base': 'base', '--pr': 'pr', '--root': 'root'} as const;

const SPECIALIST_FLAG = '--specialist';
const PROGRESS_FLAG = '--progress';
const KEEP_TEMP_FLAG = '--keep-temp';
const WORDING_FLAG = '--wording';
const SWITCHES = new Set([
  AFTER_STOP_FLAG,
  KEEP_TEMP_FLAG,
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

export const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Parses `exempt --root <dir> --base <commit> --head <commit>`; both commits as whole ids. */
export const parseExemptArguments = (
  argv: readonly string[]
):
  | {message: string; ok: false}
  | {ok: true; value: {base: string; head: string; root: string}} => {
  const parsed = parseValueFlags(argv, {
    '--base': 'base',
    '--head': 'head',
    '--root': 'root',
  });

  if (!parsed.ok) return parsed;
  if (parsed.state.json) return {message: 'unknown flag: --json', ok: false};

  const {base = '', head = '', root = ''} = parsed.state.collected;

  if (!path.isAbsolute(root)) {
    return {message: '--root needs an absolute path', ok: false};
  }

  if (!COMMIT_ID.test(base) || !COMMIT_ID.test(head)) {
    return {message: '--base and --head each need a full commit id', ok: false};
  }

  return {ok: true, value: {base, head, root}};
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

/** Parses `run --pr <n> [--root <dir>] [--base <branch>] [--specialist] [--wording] [--after-stop] [--progress] [--keep-temp]`. */
export const parseAuditArguments = (
  argv: readonly string[],
  currentDirectory: string
):
  | {message: string; ok: false}
  | {
      ok: true;
      value: {
        baseBranch?: string;
        isAfterStop: boolean;
        isKeepTemp: boolean;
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

  return {
    ok: true,
    value: {
      ...(base === undefined ? {} : {baseBranch: base}),
      isAfterStop: rest.includes(AFTER_STOP_FLAG),
      isKeepTemp: rest.includes(KEEP_TEMP_FLAG),
      isProgress: rest.includes(PROGRESS_FLAG),
      isSpecialist: rest.includes(SPECIALIST_FLAG),
      isWordingAsked: rest.includes(WORDING_FLAG),
      pr: checked.pr,
      root: checked.root,
    },
  };
};
