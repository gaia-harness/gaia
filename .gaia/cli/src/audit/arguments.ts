import path from 'node:path';
import {parseValueFlags} from '../util/parse-value-flags.js';
import {resolveRepoRoot} from '../util/repo-root.js';

const FLAGS = {'--base': 'base', '--pr': 'pr', '--root': 'root'} as const;

const SPECIALIST_FLAG = '--specialist';
const PROGRESS_FLAG = '--progress';

/** Parses `run --pr <n> [--root <dir>] [--base <branch>] [--specialist] [--progress]`. */
export const parseAuditArguments = (
  argv: readonly string[],
  currentDirectory: string
):
  | {message: string; ok: false}
  | {
      ok: true;
      value: {
        baseBranch?: string;
        isProgress: boolean;
        isSpecialist: boolean;
        pr: number;
        root: string;
      };
    } => {
  if (argv[0] !== 'run') return {message: 'expected `run`', ok: false};

  const rest = argv.slice(1);
  const parsed = parseValueFlags(
    rest.filter(
      (argument) => argument !== SPECIALIST_FLAG && argument !== PROGRESS_FLAG
    ),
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

  return {
    ok: true,
    value: {
      ...(base === undefined ? {} : {baseBranch: base}),
      isProgress: rest.includes(PROGRESS_FLAG),
      isSpecialist: rest.includes(SPECIALIST_FLAG),
      pr: Number(pr),
      root: root ?? resolveRepoRoot(currentDirectory),
    },
  };
};
