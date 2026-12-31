/**
 * `gaia wiki chain <begin|commit|finish|refresh-nudge>` handler.
 *
 * Lands a `/gaia-wiki` run (sync → consolidate → lint) as ONE commit on ONE
 * branch and ONE PR. The router (`references/wiki.md`) isolates the run on its
 * own `wiki/<YYYY-MM-DD-HHMM>` branch first (`references/isolation.md`), then
 * calls:
 *   begin   once, before sync         → refuse a protected branch
 *   commit  once, after lint          → commit every stage's wiki/ edits as
 *                                        `wiki: <YYYY-MM-DD> <HH:MM> UTC`
 *   finish  once, after commit        → push + PR + PR review gate + auto-merge
 *   refresh-nudge after merge cleanup  → write the main checkout's wiki drift
 *                                        into the statusline cache
 *
 * Waiting for the merge and the local cleanup are not the CLI's: the router
 * runs them through the shared work lifecycle
 * (`references/work-lifecycle.md`, `## 7. Merge` and `## 8. Cleanup`), like
 * every other GAIA command that opens a PR.
 *
 * `begin` runs BEFORE sync on purpose: a run whose isolation never left
 * main/master stops before any stage edits, and `commit` refuses there too, so
 * nothing commits straight onto the base branch. The CLI never cuts a branch:
 * the isolation decision (feature branch in place, or a linked worktree) is the
 * router's. On a branch outside the `wiki/<YYYY-MM-DD-HHMM>` shape, `finish`
 * opens no PR and leaves the commit for the developer to land their own way.
 *
 * Determinism contract: no prose narration on stdout (one-line summaries
 * only), every branch, commit, push and PR git/gh call routes through an
 * injectable `runner`, and exit
 * codes are 0 (ok) / 1 (user-correctable refusal) / 2 (unexpected git/gh
 * process failure, stderr piped through).
 */
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {lookupOwn} from '../util/argv.js';
import {finish} from './chain-finish.js';
import {
  branchTimestamp,
  passthroughFailure,
  resolveRoot,
  stepOk,
  unknownFlag,
  utcTimestamp,
  wikiLandingSubject,
} from './chain-shared.js';
import type {RunOptions} from './chain-shared.js';
import {
  currentBranch,
  defaultRunner,
  inspectWorkingTree,
  isProtectedBranch,
} from './util/branch.js';
import {refuse, UNEXPECTED_EXIT} from './util/land.js';
import {
  invalidateStatuslineCache,
  refreshWikiDriftInCache,
} from './util/statusline-cache.js';

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

const HELP_TEXT = `Usage: gaia wiki chain <begin|commit|finish|refresh-nudge> [args]

  begin                        Refuse main/master: the run must already be
                               isolated on its own branch. No-op elsewhere.
  commit                       Commit every stage's wiki/ changes in place as
                               "wiki: <YYYY-MM-DD> <HH:MM> UTC", then
                               invalidate the statusline cache. No-op when
                               nothing changed; refuses non-wiki changes and
                               main/master.
  finish                       Push the wiki branch, open one PR, and enable
                               auto-merge, staying on the branch. It requires
                               pr-review-gate.sh check to pass (a complete PR
                               review with no audit record of the head, or an
                               audit record of it that passes the merge check,
                               or a change to comments, docs or class names
                               only) and exits 1 naming the gate line until it does
                               (2 when the gate cannot run). Where GitHub offers
                               the repository no required checks, it also exits 1
                               while CI is pending or failed (2 when the check
                               cannot run), and names the wait to run first.
                               The next run reuses the open PR. The merge wait
                               and local cleanup follow the work lifecycle.
                               Removes an empty wiki branch held in place, and
                               leaves one in a linked worktree to the caller;
                               no-op on any other branch.
  refresh-nudge                Recompute the main checkout's wiki drift and write
                               it into the statusline cache now, rather than on
                               the next background refresh. Run after cleanup.

  Exit codes:
    0  success
    1  user-correctable refusal (begin on main, non-wiki changes, ...)
    2  unexpected (git/gh failure)
`;

const begin = (argv: readonly string[], options: RunOptions): number => {
  const refusal = unknownFlag(argv);

  if (refusal !== undefined) {
    structuredError({
      code: 'invalid_arguments',
      message: refusal,
      subcommand: 'wiki chain begin',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const cwd = options.cwd ?? process.cwd();
  const runner = options.runner ?? defaultRunner;
  const repoRoot = resolveRoot(cwd, 'begin');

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

  if (isProtectedBranch(branch)) {
    return refuse(
      'chain begin: refusing to start a wiki run on main; run /gaia-wiki, which isolates the run on its own wiki branch before begin'
    );
  }

  process.stdout.write(`chain begin: in-place on ${branch}\n`);

  return EXIT_CODES.OK;
};

const commit = (argv: readonly string[], options: RunOptions): number => {
  if (argv.length > 0) {
    structuredError({
      code: 'invalid_arguments',
      message: `commit takes no arguments, got: ${argv.join(' ')}`,
      subcommand: 'wiki chain commit',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const cwd = options.cwd ?? process.cwd();
  const runner = options.runner ?? defaultRunner;
  const repoRoot = resolveRoot(cwd, 'commit');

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

  if (isProtectedBranch(branch)) {
    return refuse(
      `chain commit: refusing to commit on ${branch}; run /gaia-wiki, which isolates the run on its own wiki branch, or switch to a non-protected branch`
    );
  }

  let workingTree: ReturnType<typeof inspectWorkingTree>;

  try {
    workingTree = inspectWorkingTree(repoRoot, runner);
  } catch (error) {
    process.stderr.write(
      `chain: ${error instanceof Error ? error.message : String(error)}\n`
    );

    return UNEXPECTED_EXIT;
  }

  if (workingTree.hasNonWikiChanges) {
    return refuse('chain commit: working tree has non-wiki changes; aborting');
  }

  if (!workingTree.hasWikiChanges) {
    // A run that changed nothing leaves nothing to commit. Graceful no-op so
    // `finish` can drop the empty branch.
    process.stdout.write('chain commit: nothing to commit\n');

    return EXIT_CODES.OK;
  }

  // An in-place run has no branch timestamp, so it stamps the commit's own.
  const subject = wikiLandingSubject(
    branchTimestamp(branch) ?? utcTimestamp(options.now ?? new Date())
  );
  const addArgs = ['add', 'wiki'];
  const addResult = runner('git', addArgs, {cwd: repoRoot});

  if (!stepOk(addResult)) return passthroughFailure(addResult, 'git', addArgs);

  const commitArgs = ['commit', '-m', subject];
  const commitResult = runner('git', commitArgs, {cwd: repoRoot});

  if (!stepOk(commitResult)) {
    // Unstage `wiki` so a failed commit leaves a clean index behind.
    runner('git', ['reset', 'HEAD', '--', 'wiki'], {cwd: repoRoot});

    return passthroughFailure(commitResult, 'git', commitArgs);
  }

  invalidateStatuslineCache(repoRoot);

  process.stdout.write(`chain commit: ${subject}\n`);

  return EXIT_CODES.OK;
};

const refreshNudge = (argv: readonly string[], options: RunOptions): number => {
  if (argv.length > 0) {
    structuredError({
      code: 'invalid_arguments',
      message: `refresh-nudge takes no arguments, got: ${argv.join(' ')}`,
      subcommand: 'wiki chain refresh-nudge',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const repoRoot = resolveRoot(options.cwd ?? process.cwd(), 'refresh-nudge');

  if (repoRoot === null) return EXIT_CODES.UNKNOWN_SUBCOMMAND;

  const driftCount = refreshWikiDriftInCache(repoRoot);

  process.stdout.write(
    driftCount === null ?
      'chain refresh-nudge: no statusline cache to refresh\n'
    : `chain refresh-nudge: wiki drift ${driftCount}, statusline cache updated\n`
  );

  return EXIT_CODES.OK;
};

const ACTIONS: Readonly<
  Partial<
    Record<string, (argv: readonly string[], options: RunOptions) => number>
  >
> = {
  begin,
  commit,
  finish,
  'refresh-nudge': refreshNudge,
};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const action = argv[0];
  const rest = argv.slice(1);

  if (action === undefined || HELP_TOKENS.has(action)) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const handler = lookupOwn(ACTIONS, action);

  if (handler !== undefined) return handler(rest, options);

  structuredError({
    code: 'unknown_subcommand',
    message: `unknown wiki chain action: ${action}`,
    subcommand: `wiki chain ${action}`,
  });

  return EXIT_CODES.UNKNOWN_SUBCOMMAND;
};
