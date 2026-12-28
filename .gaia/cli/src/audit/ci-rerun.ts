/**
 * One rerun of the CI checks that gave no good answer: the ones that never
 * finished, in case they only hung, and the ones that failed, in case they are
 * flaky.
 */
import type {CheckRow} from './ci-checks.js';
import {isAnyRowPending, readRows, runIdOf} from './ci-checks.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {GH_TIMEOUT_SECONDS, sleep} from './step-helpers.js';

const POLL_SECONDS = 10;

// GitHub ends a cancelled run within seconds, after the cleanup steps of its
// jobs, or by force after five minutes.
const CANCEL_POLLS = (7 * 60) / POLL_SECONDS;

// As long as the CI wait before it.
const RERUN_POLLS = (45 * 60) / POLL_SECONDS;

// A stopped audit's flow is not cancelled, and a pending wait keeps the process up.
const isStopped = (context: FlowContext): boolean =>
  context.effects.isStopped?.() === true;

const pollUntil = async (
  context: FlowContext,
  polls: number,
  isDone: () => boolean
): Promise<boolean> => {
  for (let poll = 1; poll <= polls && !isStopped(context); poll += 1) {
    if (isDone()) return true;

    // eslint-disable-next-line no-await-in-loop -- each read waits out the interval after the one before it
    await sleep(context, POLL_SECONDS * 1000);
  }

  return false;
};

// GitHub reports no run for a check that waits on other jobs, so any run still
// going on the head may be the one holding such a check up.
const stuckRuns = (
  rows: readonly CheckRow[],
  stuck: readonly string[]
): string[] => {
  const isAnyMissing = stuck.some(
    (name) => !rows.some((row) => row.name === name)
  );
  const runs = rows
    .filter(
      (row) =>
        row.isRunningAction === true &&
        row.state === 'pending' &&
        (isAnyMissing || stuck.includes(row.name))
    )
    .flatMap(({url}) => runIdOf(url) ?? []);

  return [...new Set(runs)];
};

type Attempt = {isCompleted: boolean; number: number};

const gh = (
  context: FlowContext,
  ...args: string[]
): {isOk: boolean; stdout: string} => {
  const result = context.effects.run('gh', ['run', ...args], {
    cwd: context.root,
    timeoutSeconds: GH_TIMEOUT_SECONDS,
  });

  return {isOk: result.exitCode === 0, stdout: result.stdout.trim()};
};

/** The newest attempt of `run`; undefined when it cannot be read. */
const attemptOf = (context: FlowContext, run: string): Attempt | undefined => {
  const {stdout} = gh(
    context,
    'view',
    run,
    '--json',
    'attempt,status',
    '--jq',
    String.raw`"\(.attempt) \(.status)"`
  );
  const [, number, status] = /^(\d+) (\w+)$/.exec(stdout) ?? [];

  return number === undefined ? undefined : (
      {isCompleted: status === 'completed', number: Number(number)}
    );
};

type Restart = {
  /** It finished by itself, so no new attempt replaced its results. */
  hasEnded?: boolean;
  /** It was cancelled and could not be started again. */
  isLeftCancelled: boolean;
  /** The attempt it replaced; undefined when no new one started. */
  number?: number;
  /**
   * The ids of the run's rows once the cancel had ended it; undefined when its
   * end or the rows could not be read.
   */
  replaced?: readonly number[];
  run: string;
};

/** Cancels `run` and starts it again, unless it finished by itself first. */
const restart = async (
  context: FlowContext,
  run: string,
  head: string
): Promise<Restart> => {
  const stuck = attemptOf(context, run);

  if (stuck === undefined) return {isLeftCancelled: false, run};

  const ended: Restart = {hasEnded: true, isLeftCancelled: false, run};

  // Its results are in: starting it again would throw them away.
  if (stuck.isCompleted) return ended;

  // A run can end by itself just before this, and then refuses to be cancelled;
  // its status is what counts.
  const isCancelled = gh(context, 'cancel', run).isOk;

  if (!isCancelled && attemptOf(context, run)?.isCompleted === true) {
    return ended;
  }

  const {state} = context;

  // Noted until the rerun starts: an interrupted audit names it from here,
  // since this wait does not reach its own park then.
  if (isCancelled) {
    state.ciLeftCancelled = [...(state.ciLeftCancelled ?? []), run];
  }

  const isEnded = await pollUntil(
    context,
    CANCEL_POLLS,
    () => attemptOf(context, run)?.isCompleted === true
  );
  // A job that waits on others gets its row only as the cancel ends the run.
  // Read before the rerun, so no row here belongs to the new attempt.
  const replaced =
    isEnded ?
      readRows(context, head)
        ?.filter((row) => runIdOf(row.url) === run)
        .map(({id}) => id)
    : undefined;

  // Tried even when no read showed the end: a run left cancelled is worse than
  // one that hangs. A stopped audit starts nothing more.
  if (isStopped(context) || !gh(context, 'rerun', run).isOk) {
    return {isLeftCancelled: isCancelled, run};
  }

  state.ciLeftCancelled = state.ciLeftCancelled?.filter((left) => left !== run);

  return {isLeftCancelled: false, number: stuck.number, replaced, run};
};

type Waited = {
  head: string;
  required: readonly string[];
  /** The head's rows from before any run was cancelled. */
  rows: readonly CheckRow[];
};

/** Whether no required check still waits on a row, and none shows a restarted run's old one. */
const hasNewResults = (
  context: FlowContext,
  restarts: readonly Restart[],
  {head, required, rows}: Waited
): boolean => {
  // With a run's leftover rows unknown, no row can be told from a new one.
  if (restarts.some((restarted) => restarted.replaced === undefined)) {
    return false;
  }

  const runs = new Set(restarts.map(({run}) => run));
  const replaced = new Set([
    ...rows.filter((row) => runs.has(runIdOf(row.url) ?? '')).map(({id}) => id),
    ...restarts.flatMap((restarted) => restarted.replaced ?? []),
  ]);
  const now = readRows(context, head);

  return (
    now !== undefined &&
    required.every((name) => {
      const own = now.filter((row) => row.name === name);

      return (
        own.length > 0 &&
        own.every((row) => row.state !== 'pending' && !replaced.has(row.id))
      );
    })
  );
};

/**
 * Waits for the required checks of the new attempts of `restarts`, or for those
 * attempts to end; false when neither happens.
 */
const waitForReruns = async (
  context: FlowContext,
  restarts: readonly Restart[],
  waited: Waited
): Promise<boolean> =>
  // Until a new attempt has its own results, the head can still show the
  // cancelled one's checks: a failure, or a skipped job that reads as a pass.
  // A run can also stay open on a job no required check waits for.
  pollUntil(context, RERUN_POLLS, () => {
    const attempts = restarts.map(({number = 0, run}) => {
      const now = attemptOf(context, run);

      return now !== undefined && now.number > number ? now : undefined;
    });

    if (attempts.includes(undefined)) return false;

    return (
      attempts.every((attempt) => attempt?.isCompleted === true) ||
      hasNewResults(context, restarts, waited)
    );
  });

export type CiRerun = {
  /** The checks finished, so CI can be read again. */
  isFinished: boolean;
  /** The runs it cancelled and could not start again. */
  leftCancelled: readonly string[];
  /** The runs it started again in which a required check had already failed. */
  rerunOfFailed: readonly string[];
};

const notRerun: CiRerun = {
  isFinished: false,
  leftCancelled: [],
  rerunOfFailed: [],
};

/**
 * Cancels and reruns the GitHub Actions runs behind the `required` checks still
 * unfinished on `head`, except a run that finished by itself first, and waits
 * for the new attempts' results once every other run has one. A check no run
 * here stands behind (a status another service posts, a job held for approval)
 * cannot be rerun.
 */
export const rerunStuckChecks = async (
  context: FlowContext,
  {head, required}: {head: string; required: readonly string[]}
): Promise<CiRerun> => {
  // With no required check, none can be the stuck one, and waiting again would
  // only spend the bound a second time.
  if (required.length === 0 || isStopped(context)) return notRerun;

  const rows = readRows(context, head);

  if (rows === undefined) return notRerun;

  const stuck = required.filter((name) => isAnyRowPending(rows, name));

  // The last one finished as the wait gave up.
  if (stuck.length === 0) {
    return {isFinished: true, leftCancelled: [], rerunOfFailed: []};
  }

  const runs = stuckRuns(rows, stuck);
  const restarts = await Promise.all(
    runs.map(async (run) => restart(context, run, head))
  );
  const started = restarts.filter(({hasEnded}) => hasEnded !== true);
  const isRerun =
    restarts.length > 0 &&
    started.every(({number}) => number !== undefined) &&
    (await waitForReruns(context, started, {head, required, rows}));
  const leftCancelled = restarts
    .filter(({isLeftCancelled}) => isLeftCancelled)
    .map(({run}) => run);

  logEvent(context, {isRerun, kind: 'ci-rerun', leftCancelled, runs, stuck});

  // From the rows of before the cancel, which can itself fail a gathering job.
  const failedRuns = new Set(
    rows
      .filter((row) => row.state === 'fail' && required.includes(row.name))
      .map((row) => runIdOf(row.url))
  );
  const rerunOfFailed = started
    .filter(({number, run}) => number !== undefined && failedRuns.has(run))
    .map(({run}) => run);

  return {isFinished: isRerun, leftCancelled, rerunOfFailed};
};

/**
 * Reruns the failed jobs of the GitHub Actions runs behind `failed` once, and
 * waits for the new attempts to end. `none` when nothing could be started: a
 * check no run stands behind, or a run GitHub refuses to start again.
 * `unfinished` when a new attempt did not end in time.
 */
export const rerunFailedChecks = async (
  context: FlowContext,
  failed: readonly CheckRow[]
): Promise<'finished' | 'none' | 'unfinished'> => {
  const runs = [...new Set(failed.flatMap(({url}) => runIdOf(url) ?? []))];
  const started = await Promise.all(
    runs.map(async (run) => {
      // GitHub reruns only a finished run, and jobs that no required check
      // waits for can still be going.
      const isEnded = await pollUntil(
        context,
        RERUN_POLLS,
        () => attemptOf(context, run)?.isCompleted !== false
      );
      const number = attemptOf(context, run)?.number;

      return (
          isEnded &&
            number !== undefined &&
            gh(context, 'rerun', run, '--failed').isOk
        ) ?
          [{number, run}]
        : [];
    })
  );
  const restarts = started.flat();

  logEvent(context, {
    kind: 'ci-rerun-failed',
    runs: restarts.map(({run}) => run),
  });

  if (restarts.length === 0) return 'none';

  const isFinished = await pollUntil(context, RERUN_POLLS, () =>
    restarts.every(({number, run}) => {
      const now = attemptOf(context, run);

      return now !== undefined && now.number > number && now.isCompleted;
    })
  );

  return isFinished ? 'finished' : 'unfinished';
};
