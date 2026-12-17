/**
 * Pieces of `gaia wiki chain` shared by its actions: branch timestamp,
 * landing subject, failure passthrough, run options and root resolution.
 */
import {structuredError} from '../stderr.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import type {CommandRunner} from './util/branch.js';
import {
  commandSucceeded,
  passthroughFailure as passthroughFailureWithPrefix,
  todayUtc,
} from './util/land.js';
import type {PassthroughFailureOptions} from './util/land.js';

// The full shape `.gaia/scripts/branch-name-lib.sh name wiki` mints (UTC date
// and minute, the timestamp every GAIA maintenance branch carries). `finish`
// and `commit` match this, not the bare prefix, so a hand-named `wiki/<slug>`
// branch stays in place; the groups carry the branch's timestamp into the
// commit subject and PR title.
const WIKI_CHAIN_BRANCH_PATTERN = /^wiki\/(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})$/u;

export type Timestamp = {date: string; hours: string; minutes: string};

export const utcTimestamp = (now: Date): Timestamp => ({
  date: todayUtc(now),
  hours: String(now.getUTCHours()).padStart(2, '0'),
  minutes: String(now.getUTCMinutes()).padStart(2, '0'),
});

export const branchTimestamp = (branch: string): null | Timestamp => {
  const match = WIKI_CHAIN_BRANCH_PATTERN.exec(branch);

  if (match === null) return null;

  const [, date = '', hours = '', minutes = ''] = match;

  return {date, hours, minutes};
};

// The one commit's subject, reused as the PR title so the squash on main reads
// the same. `countDriftCommits` excludes this exact shape, so a landed run
// never reads as drift; the commit the run evaluated through is recorded in
// `wiki/.state.json`, not here.
export const wikiLandingSubject = ({date, hours, minutes}: Timestamp): string =>
  `wiki: ${date} ${hours}:${minutes} UTC`;

export const passthroughFailure = (
  result: PassthroughFailureOptions['result'],
  command: string,
  args: readonly string[]
): number =>
  passthroughFailureWithPrefix({args, command, prefix: 'chain', result});

export const stepOk = commandSucceeded;

// `SpawnSyncReturns.stdout` is typed as non-nullable `string`, but a spawn
// failure can genuinely leave it `null`/`undefined` at runtime despite the
// type declaration.
export const safeOutput = (value: null | string | undefined): string =>
  value ?? '';

export type RunOptions = {
  cwd?: string;
  /** Override the clock for deterministic tests. */
  now?: Date;
  runner?: CommandRunner;
};

export const resolveRoot = (
  cwdOption: string,
  action: string
): null | string => {
  try {
    return resolveRepoRoot(cwdOption);
  } catch {
    structuredError({
      code: 'not_a_git_repo',
      message: 'gaia wiki chain must run inside a git repository',
      subcommand: `wiki chain ${action}`,
    });

    return null;
  }
};

// `begin` and `finish` take no flags; the first token names what was refused.
export const unknownFlag = (argv: readonly string[]): string | undefined =>
  argv[0] === undefined ? undefined : `unknown flag: ${argv[0]}`;
