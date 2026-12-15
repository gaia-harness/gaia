import path from 'node:path';
import {parseValueFlags} from '../util/parse-value-flags.js';
import {resolveRepoRoot} from '../util/repo-root.js';

const FLAGS = {'--base': 'base', '--pr': 'pr', '--root': 'root'} as const;

const SPECIALIST_FLAG = '--specialist';
const LOOP_FLAG = '--loop';
const PROGRESS_FLAG = '--progress';
const KEEP_TEMP_FLAG = '--keep-temp';
const SWITCHES = new Set([
  KEEP_TEMP_FLAG,
  LOOP_FLAG,
  PROGRESS_FLAG,
  SPECIALIST_FLAG,
]);

/** Parses `run --pr <n> [--root <dir>] [--base <branch>] [--specialist | --loop] [--progress] [--keep-temp]`. */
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

  if (pr === undefined || !/^[1-9]\d{0,9}$/.test(pr)) {
    return {message: '--pr needs a PR number', ok: false};
  }

  if (root !== undefined && !path.isAbsolute(root)) {
    return {message: '--root needs an absolute path', ok: false};
  }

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
      pr: Number(pr),
      root: root ?? resolveRepoRoot(currentDirectory),
    },
  };
};
