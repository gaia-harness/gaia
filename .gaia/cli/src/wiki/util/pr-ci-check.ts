import type {CommandRunner} from './branch.js';
import {NETWORK_TIMEOUT_MILLISECONDS} from './land.js';

export type PullRequestCiCheck =
  {isUnavailable: boolean; line: string} | {mayMerge: true};

type PullRequestCiOptions = {
  cwd: string;
  prNumber: number;
  runner: CommandRunner;
};

// Exit codes of pr-wait-merge.sh, which its header defines. 0 is passed CI, or a
// repository where GitHub offers required checks and so holds the merge itself.
// NO_CHECKS_EXIT is a project with none of the CI jobs GAIA waits for, where
// stopping would never end.
const MAY_MERGE_EXIT = 0;
const NO_CHECKS_EXIT = 8;
// The verdicts that hold the merge: conflict, failed, not proved yet, closed and
// a job GitHub lost track of.
const HOLDING_EXITS = new Set([3, 4, 5, 6, 7]);
// Waiting alone never clears a conflict, a failed job or a closed pull request.
const CLOSED_EXIT = 6;
const FIX_FIRST_EXITS = new Set([3, 4, CLOSED_EXIT]);

// A spawn failure can leave stdout/stderr null at runtime despite their type.
const safeOutput = (value: null | string | undefined): string => value ?? '';

/**
 * Whether CI lets the pull request merge, by the one read of the wait script
 * that the merge hook makes for every other pull request that takes no audit:
 * where GitHub offers the repository no required checks, a merge goes through
 * whatever CI says.
 */
export const checkPullRequestCi = (
  options: PullRequestCiOptions
): PullRequestCiCheck => {
  const {cwd, prNumber, runner} = options;
  const wait = `.gaia/scripts/pr-wait-merge.sh --pr ${prNumber} --where-unenforced --attempts`;
  const result = runner('bash', [...wait.split(' '), '1'], {
    cwd,
    // The script traps TERM, and bash defers a trap until its running `gh`
    // returns, so the default signal would not end a stalled call.
    killSignal: 'SIGKILL',
    timeout: NETWORK_TIMEOUT_MILLISECONDS,
  });
  const status = result.error === undefined ? result.status : null;

  if (status === MAY_MERGE_EXIT || status === NO_CHECKS_EXIT) {
    return {mayMerge: true};
  }

  const isHeld = status !== null && HOLDING_EXITS.has(status);
  const reason =
    safeOutput(result.stderr).trim() ||
    (result.error?.message ?? 'no reason given');
  // On TIMEOUT only the last line says what stood in the way of GREEN.
  const detail = status === 5 ? reason.split('\n').slice(-1).join('') : reason;
  const verdict =
    isHeld ? safeOutput(result.stdout).trim() : 'could not be checked';

  const outcome =
    status === CLOSED_EXIT ?
      'Nothing was merged.'
    : 'The pull request stays open and nothing was merged.';
  const nextStep =
    status !== null && FIX_FIRST_EXITS.has(status) ?
      'Fix what it names, then wait'
    : 'Wait';

  return {
    isUnavailable: !isHeld,
    line: `CI on PR #${prNumber}: ${verdict} (${detail}).\n${outcome} ${nextStep} with \`bash ${wait} 20\` until it prints GREEN or NOT_NEEDED, then run gaia wiki chain finish again. On NO_CHECKS, first wait as wiki/concepts/PR Merge Workflow.md (### 4. Merge) says for it, then run gaia wiki chain finish.`,
  };
};
