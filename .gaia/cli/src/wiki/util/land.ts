import {z} from 'zod';
/**
 * Shared landing primitives for the wiki `chain` command.
 *
 * They shell out through an injected `CommandRunner` and translate git/gh
 * outcomes into the CLI's exit-code contract: 0 (ok) / 1 (refusal) /
 * 2 (unexpected).
 */
import type {SpawnSyncReturns} from 'node:child_process';
import {EXIT_CODES} from '../../exit.js';
import type {CommandRunner} from './branch.js';

/** Exit code for an unexpected git/gh process failure. */
export const UNEXPECTED_EXIT = 2;

/** UTC `YYYY-MM-DD`; the date component of a `wiki/<YYYY-MM-DD-HHMM>` branch. */
export const todayUtc = (now: Date = new Date()): string => {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
};

/** Print a user-correctable refusal to stderr and return exit code 1. */
export const refuse = (message: string): number => {
  process.stderr.write(`${message}\n`);

  return EXIT_CODES.UNKNOWN_SUBCOMMAND;
};

/** A git/gh step succeeded: no spawn error and a zero exit status. */
export const commandSucceeded = (result: SpawnSyncReturns<string>): boolean =>
  result.error === undefined && (result.status ?? -1) === 0;

// `SpawnSyncReturns.stdout`/`.stderr` are typed as non-nullable `string`, but
// a spawn failure can genuinely leave them `null`/`undefined` at runtime
// despite the type declaration.
const safeOutput = (value: null | string | undefined): string => value ?? '';

export type PassthroughFailureOptions = {
  args: readonly string[];
  command: string;
  prefix: string;
  result: SpawnSyncReturns<string>;
};

/**
 * Surface a failing git/gh step (command + argv + its stderr) under `prefix`
 * and return exit code 2. The caller gets enough context to diagnose without
 * re-running; the CLI adds nothing beyond that.
 */
export const passthroughFailure = (
  options: PassthroughFailureOptions
): number => {
  const {args, command, prefix, result} = options;
  const stderr = safeOutput(result.stderr).trim();
  const errorPart =
    result.error === undefined ? '' : ` (${result.error.message})`;
  const status = result.status ?? -1;
  process.stderr.write(
    `${prefix}: ${command} ${args.join(' ')} exited ${status}${errorPart}\n`
  );

  if (stderr.length > 0) process.stderr.write(`${stderr}\n`);

  return UNEXPECTED_EXIT;
};

export type OutOfScopeStampOptions = {
  branch: string;
  cwd: string;
  prefix: string;
  runner: CommandRunner;
};

/**
 * Whether the landing PR is ready for review after the stamp step. `ready`
 * carries the head the stamp step verified, the only one a merge may bind to.
 */
export type OutOfScopeStampResult =
  | {headSha: string; state: 'ready'}
  // `isRerunNext`: the printed next step is a rerun, not a manual merge.
  | {isRerunNext?: boolean; state: 'flip-failed' | StampRefusal['state']};

const OUT_OF_SCOPE_DESCRIPTION = 'skipped: out of scope';

// A gh or git call that stalls must not hang the land: past this it reads as a
// command that could not answer.
export const NETWORK_TIMEOUT_MILLISECONDS = 60_000;

/**
 * What `resolve-audit-members.sh` prints (it exits 2, as for any query it cannot
 * answer) when the path classes hold a key that is not a class, or a wildcard
 * glob: a configuration error a person fixes, so the stamp refuses instead of
 * reporting a failed command.
 */
export const PATH_CLASSES_REFUSALS = [
  'hold a key that is not a class',
  'hold a glob with ? or [',
] as const;

const PullRequestRecordSchema = z.object({
  baseRefName: z.string().min(1),
  files: z.array(z.object({path: z.string()})),
  headRefOid: z.string().min(1),
});

type PullRequestRecordResult =
  {reason: string} | {record: z.infer<typeof PullRequestRecordSchema>};

const failureDetail = (result: SpawnSyncReturns<string>): string => {
  const stderr = safeOutput(result.stderr).trim();

  return stderr === '' ? `exit ${result.status ?? -1}` : stderr;
};

const readPullRequestRecord = (
  options: OutOfScopeStampOptions
): PullRequestRecordResult => {
  const {branch, cwd, runner} = options;
  const view = runner(
    'gh',
    ['pr', 'view', branch, '--json', 'files,headRefOid,baseRefName'],
    {cwd, timeout: NETWORK_TIMEOUT_MILLISECONDS}
  );

  if (!commandSucceeded(view)) {
    return {reason: `could not read the pull request (${failureDetail(view)})`};
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(safeOutput(view.stdout));
  } catch {
    return {reason: 'the pull request record is not JSON'};
  }

  const record = PullRequestRecordSchema.safeParse(parsed);

  return record.success ?
      {record: record.data}
    : {reason: 'the pull request record is malformed'};
};

// `refused`: the pull request or the path-classes configuration does not
// qualify, so a person has to act.
// `unavailable`: a command (git, gh, the resolver, the status POST) failed,
// timed out or gave an answer that does not parse, so the cause is not the pull
// request.
// `nextStep` replaces the PR Merge Workflow where that workflow would refuse
// for the same cause.
type StampRefusal = {
  nextStep?: string;
  reason: string;
  state: 'refused' | 'unavailable';
};

/** Whether the PR is known to be open ready; an unreadable state is not. */
export const isOpenedReady = (options: OutOfScopeStampOptions): boolean => {
  const {branch, cwd, runner} = options;
  const draftState = runner(
    'gh',
    ['pr', 'view', branch, '--json', 'isDraft', '--jq', '.isDraft'],
    {cwd, timeout: NETWORK_TIMEOUT_MILLISECONDS}
  );

  return (
    commandSucceeded(draftState) &&
    safeOutput(draftState.stdout).trim() === 'false'
  );
};

/**
 * Post the out-of-scope success on a head that carries no `GAIA-Audit` status,
 * and return why not when it cannot. The combined status holds the latest state
 * per context but pages its contexts, so every page is read. A success, the
 * audit driver's own among them, is kept; any other state is a verdict this
 * stamp must not cover, and a lookup that fails cannot rule one out.
 */
const stampUncarriedHead = (
  options: OutOfScopeStampOptions,
  headSha: string
): StampRefusal | undefined => {
  const {cwd, runner} = options;
  const current = runner(
    'gh',
    [
      'api',
      '--paginate',
      `repos/{owner}/{repo}/commits/${headSha}/status`,
      '--jq',
      '.statuses[] | select(.context == "GAIA-Audit") | .state',
    ],
    {cwd, timeout: NETWORK_TIMEOUT_MILLISECONDS}
  );

  if (!commandSucceeded(current)) {
    return {
      reason: `could not read the head's statuses (${failureDetail(current)})`,
      state: 'unavailable',
    };
  }

  const currentState = safeOutput(current.stdout).trim();

  if (currentState === 'success') return undefined;

  if (currentState !== '') {
    return {
      reason: `the head already carries GAIA-Audit ${currentState}`,
      state: 'refused',
    };
  }

  const post = runner(
    'gh',
    [
      'api',
      '-X',
      'POST',
      `repos/{owner}/{repo}/statuses/${headSha}`,
      '-f',
      'state=success',
      '-f',
      'context=GAIA-Audit',
      '-f',
      `description=${OUT_OF_SCOPE_DESCRIPTION}`,
    ],
    // A POST that timed out may still have landed; the next run's lookup finds
    // that success and keeps it, so the retry is safe.
    {cwd, timeout: NETWORK_TIMEOUT_MILLISECONDS}
  );

  return commandSucceeded(post) ? undefined : (
      {
        reason: `the status POST failed (${failureDetail(post)})`,
        state: 'unavailable',
      }
    );
};

/**
 * Post the `GAIA-Audit` out-of-scope success status on the landing branch's
 * head, for the wiki-only PR the CLI merges itself with auto-merge, outside the
 * Claude Code merge hook that stamps every other bypass PR, then mark a draft
 * PR ready for review (a PR opened ready is left as is). A head that already
 * carries a `GAIA-Audit` success gets no post; one carrying any other
 * `GAIA-Audit` state refuses. Call it after `gh pr create` and before the
 * auto-merge step.
 *
 * The subject is the pull request, not the local checkout: the lander cuts
 * its branch from a local default branch that can carry commits origin never
 * received, and a diff against it would hide those commits from the path
 * classifier while the PR still contains them. So the changed set is the PR's
 * own file list, its recorded head must be the commit this checkout holds, and
 * the path classes are resolved against the PR base fetched from the remote.
 *
 * Refuses (one stderr line, no POST) unless every PR path is under `wiki/`, the
 * recorded head equals local `HEAD`, and the audit's path classes label no path
 * in the diff. The class check keeps a later class that reaches a `wiki/` path
 * from letting the path check alone clear an in-scope PR. Any
 * failure to answer refuses too, since "could not answer" is not "nobody is
 * owed".
 *
 * The ready flip runs strictly after the status POST, so a reviewer is notified
 * only once the status exists. The result tells the caller whether the pull
 * request is now ready, and every result but `ready` forbids queuing the merge:
 * `refused` and `unavailable` (see `StampRefusal`) leave the PR unmerged, and
 * `flip-failed` leaves a posted status on a still-draft PR.
 * Each prints its own next step, and the status is never rolled back.
 */
export const postOutOfScopeStamp = (
  options: OutOfScopeStampOptions
): OutOfScopeStampResult => {
  const {branch, cwd, prefix, runner} = options;

  const stopPost = ({
    nextStep,
    reason,
    state,
  }: StampRefusal): OutOfScopeStampResult => {
    process.stderr.write(
      `${prefix}: GAIA-Audit out-of-scope stamp not posted: ${reason}; ${nextStep ?? 'run the PR Merge Workflow on this pull request'}\n`
    );

    return {isRerunNext: nextStep !== undefined, state};
  };
  const refusePost = (reason: string): OutOfScopeStampResult =>
    stopPost({reason, state: 'refused'});
  const failPost = (reason: string): OutOfScopeStampResult =>
    stopPost({reason, state: 'unavailable'});

  const read = readPullRequestRecord(options);

  if ('reason' in read) {
    return failPost(read.reason);
  }

  const {record} = read;

  const head = runner('git', ['rev-parse', 'HEAD'], {cwd});
  const headSha = commandSucceeded(head) ? safeOutput(head.stdout).trim() : '';

  if (headSha === '') {
    return failPost('could not resolve the head commit');
  }

  if (record.headRefOid !== headSha) {
    return refusePost(
      'the pull request head is not the commit this checkout holds'
    );
  }

  if (
    record.files.length === 0 ||
    record.files.some((file) => !file.path.startsWith('wiki/'))
  ) {
    return refusePost('the pull request changes paths outside wiki/');
  }

  // A base name that starts with `-` would be read as an option by `git fetch`.
  if (record.baseRefName.startsWith('-')) {
    return refusePost('the pull request base name is not a branch name');
  }

  const fetchBase = runner('git', ['fetch', 'origin', record.baseRefName], {
    cwd,
    timeout: NETWORK_TIMEOUT_MILLISECONDS,
  });

  if (!commandSucceeded(fetchBase)) {
    return failPost(
      `could not fetch origin/${record.baseRefName} (${failureDetail(fetchBase)})`
    );
  }

  const classes = runner(
    'bash',
    [
      '.gaia/scripts/resolve-audit-members.sh',
      '--root',
      cwd,
      '--base',
      `origin/${record.baseRefName}`,
    ],
    {cwd, timeout: NETWORK_TIMEOUT_MILLISECONDS}
  );

  if (!commandSucceeded(classes)) {
    // The audit's preflight refuses the same definition, so the PR Merge
    // Workflow is no next step for it.
    const stderr = safeOutput(classes.stderr);

    return PATH_CLASSES_REFUSALS.some((refusal) => stderr.includes(refusal)) ?
        stopPost({
          nextStep: 'then run gaia wiki chain finish again',
          reason: failureDetail(classes),
          state: 'refused',
        })
      : failPost(
          `resolve-audit-members.sh could not answer (${failureDetail(classes)})`
        );
  }

  const labels = safeOutput(classes.stdout)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (labels.length > 0) {
    return refusePost(
      `the audit's path classes label this diff ${labels.join(', ')}`
    );
  }

  const stampRefusal = stampUncarriedHead(options, headSha);

  if (stampRefusal !== undefined) return stopPost(stampRefusal);

  // A pull request opened ready (a private repository that refuses drafts) has
  // nothing to flip; an unreadable draft state falls through to the flip.
  if (isOpenedReady(options)) return {headSha, state: 'ready'};

  const ready = runner('gh', ['pr', 'ready', branch], {
    cwd,
    timeout: NETWORK_TIMEOUT_MILLISECONDS,
  });

  if (!commandSucceeded(ready)) {
    process.stderr.write(
      `${prefix}: GAIA-Audit status posted but the draft flip failed (${failureDetail(ready)}); run: gh pr ready ${branch}\n`
    );

    return {state: 'flip-failed'};
  }

  return {headSha, state: 'ready'};
};
