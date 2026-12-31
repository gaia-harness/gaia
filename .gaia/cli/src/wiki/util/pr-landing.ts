import type {SpawnSyncReturns} from 'node:child_process';
import {EXIT_CODES} from '../../exit.js';
import type {CommandRunner} from './branch.js';
import {
  isOpenedReady,
  NETWORK_TIMEOUT_MILLISECONDS,
  passthroughFailure as passthroughFailureWithPrefix,
  postOutOfScopeStamp,
  commandSucceeded as stepOk,
  UNEXPECTED_EXIT,
} from './land.js';
import type {OutOfScopeStampOptions, OutOfScopeStampResult} from './land.js';
import {checkPullRequestCi} from './pr-ci-check.js';
import {checkPullRequestReview, findOpenPullRequest} from './pr-review-gate.js';

type GhArtifact = {number: number; repo?: string};

// A repository's pre-push hook runs inside `git push`, so the push gets far
// longer than a bare network call before it counts as stalled.
const PUSH_TIMEOUT_MILLISECONDS = 600_000;

// `SpawnSyncReturns.stdout` is typed as non-nullable `string`, but a spawn
// failure can genuinely leave it `null`/`undefined` at runtime despite the
// type declaration.
const safeOutput = (value: null | string | undefined): string => value ?? '';

const PR_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/u;

/**
 * Parse the first anchored `.../pull/<n>` URL out of `gh pr create`'s stdout.
 * A non-URL line, an `/issues/` URL, or an owner/repo outside the safe
 * character class all return `undefined` rather than a partial artifact.
 */
const parsePrUrl = (text: string): GhArtifact | undefined => {
  const match = PR_URL.exec(text);

  if (match === null) return undefined;

  const repo = match[1];
  const numberToken = match[2];

  if (repo === undefined || numberToken === undefined) return undefined;

  const number = Number.parseInt(numberToken, 10);

  if (!Number.isSafeInteger(number) || number <= 0) return undefined;

  return {number, repo};
};

const artifactOf = (
  record: undefined | {number: number}
): GhArtifact | undefined =>
  record === undefined ? undefined : {number: record.number};

const DRAFT_UNSUPPORTED =
  /draft.*(?:not supported|unsupported)|(?:not supported|unsupported).*draft/i;

type OpenPullRequestOptions = {
  prBody: string;
  prTitle: string;
  repoRoot: string;
  runner: CommandRunner;
};

type OpenPullRequestResult = {args: string[]; result: SpawnSyncReturns<string>};

/**
 * Open the PR as a draft, or ready where GitHub refuses drafts. An exact
 * PRIVATE visibility answer opens it ready (some plans refuse drafts there);
 * a draft create refused for unsupported drafts is retried once as ready.
 */
const openPullRequest = (
  options: OpenPullRequestOptions
): OpenPullRequestResult => {
  const {prBody, prTitle, repoRoot, runner} = options;
  const createArgs = (draft: boolean): string[] => [
    'pr',
    'create',
    ...(draft ? ['--draft'] : []),
    '--title',
    prTitle,
    '--body',
    prBody,
  ];
  const networkOptions = {
    cwd: repoRoot,
    timeout: NETWORK_TIMEOUT_MILLISECONDS,
  };
  const visibility = runner(
    'gh',
    ['repo', 'view', '--json', 'visibility', '--jq', '.visibility'],
    networkOptions
  );
  const isPrivate =
    stepOk(visibility) && safeOutput(visibility.stdout).trim() === 'PRIVATE';
  const args = createArgs(!isPrivate);
  const result = runner('gh', args, networkOptions);

  if (
    stepOk(result) ||
    isPrivate ||
    !DRAFT_UNSUPPORTED.test(safeOutput(result.stderr))
  ) {
    return {args, result};
  }

  const readyArgs = createArgs(false);

  return {args: readyArgs, result: runner('gh', readyArgs, networkOptions)};
};

/** Print the stop line for a stamp that was not `ready`; return the exit code. */
const reportUnqueued = (
  stamp: Exclude<OutOfScopeStampResult, {state: 'ready'}>,
  options: OutOfScopeStampOptions
): number => {
  const {branch} = options;
  const {isRerunNext = false, state} = stamp;
  // A failed flip leaves a draft and already printed the `gh pr ready` command.
  const isFlipFailed = state === 'flip-failed';
  const isReady = !isFlipFailed && isOpenedReady(options);
  // A rerun flips the draft itself, so only a manual merge needs the hint.
  const nextStep =
    isReady || isFlipFailed || isRerunNext ?
      ''
    : `; mark it ready before merging: gh pr ready ${branch}`;

  process.stderr.write(
    `chain finish: ${branch} stays an open ${isReady ? 'PR' : 'draft PR'} and auto-merge is not queued${nextStep}\n`
  );

  return state === 'unavailable' ? UNEXPECTED_EXIT : (
      EXIT_CODES.UNKNOWN_SUBCOMMAND
    );
};

export type QueueAutoMergeResult = {
  artifact?: GhArtifact;
  failureCode?: number;
};

type QueueAutoMergeOptions = {
  branch: string;
  prBody: string;
  prTitle: string;
  repoRoot: string;
  runner: CommandRunner;
};

/**
 * Push the wiki branch, open its PR as a draft (ready on a private repository
 * that refuses drafts) or reuse the one already open for it, require
 * `pr-review-gate.sh check` to pass (a complete PR review with no audit record
 * of the head, an audit record of it that passes the merge check, or a proof that
 * the pull request changes only comments, docs or class names), require CI to
 * have passed where GitHub offers the repository no required checks, post the
 * out-of-scope stamp on a head that carries no `GAIA-Audit` status (a success is
 * kept; any other state stops the land, below), mark the PR ready, and queue
 * auto-merge. Runs while still on the wiki branch so `gh pr merge` targets its
 * PR; once `push` succeeds the branch exists on the remote and is left for the
 * maintainer to resolve rather than force-reverted.
 *
 * A gate refusal (an absent or incomplete review with no clean audit of the
 * head, or an audit record of it that does not pass the merge check) stops the
 * land before the stamp and the merge with the PR left open: the caller
 * completes the review, or runs `gaia audit run` to a clean record for the head,
 * then finishes again on the open PR. CI that is pending, failed or unread there
 * stops it at the same point, and the caller waits and finishes again. A flip
 * that failed stops the land before the merge step with the PR still an open
 * draft. Any stamp that did not post stops the land before the merge step too,
 * whether the PR is a draft or was opened ready where drafts are refused.
 */
export const queueAutoMerge = (
  options: QueueAutoMergeOptions
): QueueAutoMergeResult => {
  const {branch, prBody, prTitle, repoRoot, runner} = options;
  const failure = (
    result: SpawnSyncReturns<string>,
    command: string,
    args: readonly string[]
  ): QueueAutoMergeResult => ({
    failureCode: passthroughFailureWithPrefix({
      args,
      command,
      prefix: 'chain',
      result,
    }),
  });

  const pushArgs = ['push', '-u', 'origin', branch];
  const push = runner('git', pushArgs, {
    cwd: repoRoot,
    timeout: PUSH_TIMEOUT_MILLISECONDS,
  });

  if (!stepOk(push)) return failure(push, 'git', pushArgs);

  const openPullRequestRecord = findOpenPullRequest({
    branch,
    cwd: repoRoot,
    runner,
  });
  let artifact: GhArtifact | undefined;

  if (openPullRequestRecord === undefined) {
    const created = openPullRequest({prBody, prTitle, repoRoot, runner});

    if (!stepOk(created.result)) {
      return failure(created.result, 'gh', created.args);
    }

    // The URL regex is anchored to github.com, so an enterprise host's URL
    // parses to nothing; the branch's own open PR then names the number.
    artifact =
      parsePrUrl(safeOutput(created.result.stdout)) ??
      artifactOf(findOpenPullRequest({branch, cwd: repoRoot, runner}));
  } else {
    artifact = artifactOf(openPullRequestRecord);
  }

  if (artifact === undefined) {
    process.stderr.write(
      `chain finish: could not read the pull request number for ${branch}; no review check, stamp or auto-merge ran\n`
    );

    return {failureCode: EXIT_CODES.UNKNOWN_SUBCOMMAND};
  }

  const review = checkPullRequestReview({
    cwd: repoRoot,
    prNumber: artifact.number,
    runner,
  });

  if ('line' in review) {
    process.stderr.write(`${review.line}\n`);

    return {
      failureCode:
        review.isUnavailable ? UNEXPECTED_EXIT : EXIT_CODES.UNKNOWN_SUBCOMMAND,
    };
  }

  // Ahead of the stamp, which also marks the pull request ready.
  const ci = checkPullRequestCi({
    cwd: repoRoot,
    prNumber: artifact.number,
    runner,
  });

  if ('line' in ci) {
    process.stderr.write(`${ci.line}\n`);

    return {
      failureCode:
        ci.isUnavailable ? UNEXPECTED_EXIT : EXIT_CODES.UNKNOWN_SUBCOMMAND,
    };
  }

  // `--auto` merges outside the Claude Code merge hook, so nothing else posts
  // GAIA-Audit for a wiki-only PR on a branch that requires it. The poster
  // refuses a diff that leaves `wiki/` or that the audit's path classes label.
  const stamp = postOutOfScopeStamp({
    branch,
    cwd: repoRoot,
    prefix: 'chain finish',
    runner,
  });

  if (stamp.state !== 'ready') {
    return {
      failureCode: reportUnqueued(stamp, {
        branch,
        cwd: repoRoot,
        prefix: 'chain finish',
        runner,
      }),
    };
  }

  // Bound to the head the stamp step classified: auto-merge lands whatever
  // head the PR holds when its checks pass, so a later push to the branch
  // would otherwise merge a head nothing classified wherever GAIA-Audit is
  // not a required context.
  const mergeArgs = [
    'pr',
    'merge',
    '--squash',
    '--auto',
    '--delete-branch',
    '--match-head-commit',
    stamp.headSha,
  ];
  const merge = runner('gh', mergeArgs, {
    cwd: repoRoot,
    timeout: NETWORK_TIMEOUT_MILLISECONDS,
  });

  if (!stepOk(merge)) return failure(merge, 'gh', mergeArgs);

  return {artifact};
};
