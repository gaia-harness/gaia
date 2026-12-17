/**
 * `gaia wiki chain finish`: push the wiki branch, open one PR and queue
 * auto-merge, or remove an empty wiki branch. Documented in `chain.ts`.
 */
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {resolveMainWorktreeRoot, sameRealPath} from '../util/main-root.js';
import {
  branchTimestamp,
  passthroughFailure,
  resolveRoot,
  safeOutput,
  stepOk,
  unknownFlag,
  wikiLandingSubject,
} from './chain-shared.js';
import type {RunOptions} from './chain-shared.js';
import {
  currentBranch,
  defaultBranch,
  defaultRunner,
  inspectWorkingTree,
} from './util/branch.js';
import type {CommandRunner} from './util/branch.js';
import {UNEXPECTED_EXIT} from './util/land.js';
import {queueAutoMerge} from './util/pr-landing.js';

// An unresolvable main root reads as the main checkout, so the empty-branch
// cleanup still tries its checkout and reports that failure itself.
const isLinkedWorktree = (repoRoot: string): boolean => {
  try {
    return !sameRealPath(repoRoot, resolveMainWorktreeRoot(repoRoot));
  } catch {
    return false;
  }
};

type FinishEmptyBranchOptions = {
  base: string;
  branch: string;
  repoRoot: string;
  runner: CommandRunner;
};

/**
 * `chain finish` when the branch has zero commits ahead of `base`: a clean
 * tree means every stage was a no-op, so drop the empty branch and return to
 * base rather than open an empty PR. A dirty tree means the run stopped
 * before its commit (sync's fabrication guard aborts without committing);
 * leave the branch and changes in place for the maintainer to resolve.
 *
 * In a linked worktree the base is checked out in the main checkout, so
 * `git checkout <base>` would fail, and the checked-out branch cannot be
 * deleted from inside its own tree. The router removes the tree and the
 * branch together (`references/isolation.md`).
 */
const finishEmptyBranch = (options: FinishEmptyBranchOptions): number => {
  const {base, branch, repoRoot, runner} = options;
  let dirty = true;

  try {
    const tree = inspectWorkingTree(repoRoot, runner);
    dirty = tree.hasWikiChanges || tree.hasNonWikiChanges;
  } catch {
    dirty = true;
  }

  if (dirty) {
    process.stdout.write(
      `chain finish: ${branch} has uncommitted changes and no commits; left in place for review\n`
    );

    return EXIT_CODES.OK;
  }

  if (isLinkedWorktree(repoRoot)) {
    process.stdout.write(
      `chain finish: nothing to land; ${branch} is held by a linked worktree, left for the caller to remove\n`
    );

    return EXIT_CODES.OK;
  }

  const checkoutArgs = ['checkout', base];
  const checkoutResult = runner('git', checkoutArgs, {cwd: repoRoot});

  if (!stepOk(checkoutResult))
    return passthroughFailure(checkoutResult, 'git', checkoutArgs);

  runner('git', ['branch', '-D', branch], {cwd: repoRoot});
  process.stdout.write(
    `chain finish: nothing to land; removed empty branch ${branch}\n`
  );

  return EXIT_CODES.OK;
};

export const finish = (
  argv: readonly string[],
  options: RunOptions
): number => {
  const refusal = unknownFlag(argv);

  if (refusal !== undefined) {
    structuredError({
      code: 'invalid_arguments',
      message: refusal,
      subcommand: 'wiki chain finish',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const cwd = options.cwd ?? process.cwd();
  const runner = options.runner ?? defaultRunner;
  const repoRoot = resolveRoot(cwd, 'finish');

  if (repoRoot === null) return EXIT_CODES.UNKNOWN_SUBCOMMAND;

  let branch: string;

  try {
    branch = currentBranch(repoRoot, runner);
  } catch (error) {
    process.stderr.write(
      `chain: ${error instanceof Error ? error.message : String(error)}\n`
    );

    return UNEXPECTED_EXIT;
  }

  const timestamp = branchTimestamp(branch);

  if (timestamp === null) {
    // Not a branch the router isolated the run on. The commit already lives
    // on the developer's branch; opening a PR is their call.
    process.stdout.write(
      `chain finish: in-place commits remain on ${branch}; no PR opened\n`
    );

    return EXIT_CODES.OK;
  }

  const base = defaultBranch(repoRoot, runner);
  // A worktree is cut from the remote's base, not the local one, so a local
  // base that trails the remote would count the remote's own commits as this
  // run's and push a branch with nothing to land.
  const remoteBase = `origin/${base}`;
  const remoteBaseExists = stepOk(
    runner(
      'git',
      ['rev-parse', '--verify', '--quiet', `refs/remotes/${remoteBase}`],
      {
        cwd: repoRoot,
      }
    )
  );
  const countArgs = [
    'rev-list',
    '--count',
    `${remoteBaseExists ? remoteBase : base}..HEAD`,
  ];
  const countResult = runner('git', countArgs, {cwd: repoRoot});

  if (!stepOk(countResult))
    return passthroughFailure(countResult, 'git', countArgs);

  const ahead = Number.parseInt(safeOutput(countResult.stdout).trim(), 10);

  if (!Number.isNaN(ahead) && ahead === 0) {
    return finishEmptyBranch({base, branch, repoRoot, runner});
  }

  const prTitle = wikiLandingSubject(timestamp);
  const prBody =
    'Automated /gaia-wiki landing (sync + consolidate + lint) via `gaia wiki chain finish`.';

  const queued = queueAutoMerge({
    branch,
    prBody,
    prTitle,
    repoRoot,
    runner,
  });

  if (queued.failureCode !== undefined) {
    return queued.failureCode;
  }

  const {artifact} = queued;
  const prLabel = artifact === undefined ? 'PR' : `PR #${artifact.number}`;

  // `--auto` returns before the merge lands. The router waits on it and cleans
  // up through the work lifecycle, so `finish` stays on the branch and never
  // reports a merge it has not seen.
  process.stdout.write(
    `chain finish: opened ${prLabel} for ${branch}; auto-merge queued, merge not yet confirmed\n`
  );

  return EXIT_CODES.OK;
};
