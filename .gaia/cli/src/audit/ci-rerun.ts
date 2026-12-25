/** One rerun of the CI checks that never finished, in case they only hung. */
import type {CheckRow} from './ci-checks.js';
import {readRows, runIdOf, stateOf} from './ci-checks.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {GH_TIMEOUT_SECONDS, sleep} from './step-helpers.js';

const POLL_SECONDS = 10;

// GitHub ends a cancelled run within seconds, or after the cleanup steps of its
// jobs.
const CANCEL_POLLS = (5 * 60) / POLL_SECONDS;

// As long as the CI wait before it.
const RERUN_POLLS = (45 * 60) / POLL_SECONDS;

const pollUntil = async (
  context: FlowContext,
  polls: number,
  isDone: () => boolean
): Promise<boolean> => {
  for (let poll = 1; poll <= polls; poll += 1) {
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

/** Cancels `run` and starts it again; the number of the attempt cancelled, undefined when GitHub did not. */
const restart = async (
  context: FlowContext,
  run: string
): Promise<number | undefined> => {
  const stuck = attemptOf(context, run);

  if (stuck === undefined) return undefined;

  // A run can end by itself just before this, and then refuses to be cancelled;
  // its status is what counts.
  gh(context, 'cancel', run);

  const hasEnded = await pollUntil(
    context,
    CANCEL_POLLS,
    () => attemptOf(context, run)?.isCompleted === true
  );

  return hasEnded && gh(context, 'rerun', run).isOk ? stuck.number : undefined;
};

/** Starts every one of `runs` again and waits for their new attempts; false, without that wait, when any could not be started. */
const rerunAll = async (
  context: FlowContext,
  runs: readonly string[]
): Promise<boolean> => {
  const cancelled = await Promise.all(
    runs.map(async (run) => ({number: await restart(context, run), run}))
  );

  if (cancelled.some(({number}) => number === undefined)) return false;

  // Until a new attempt is done, the head can still show the cancelled one's
  // checks: a failure, or a skipped job that reads as a pass.
  return pollUntil(context, RERUN_POLLS, () =>
    cancelled.every(({number = 0, run}) => {
      const now = attemptOf(context, run);

      return now !== undefined && now.number > number && now.isCompleted;
    })
  );
};

/**
 * Cancels and reruns the GitHub Actions runs behind the `required` checks still
 * unfinished on `head`. True when they finished and CI can be read again; a
 * check no run here stands behind (a status another service posts, a job held
 * for approval) cannot be rerun.
 */
export const rerunStuckChecks = async (
  context: FlowContext,
  {head, required}: {head: string; required: readonly string[]}
): Promise<boolean> => {
  // With no required check, none can be the stuck one, and waiting again would
  // only spend the bound a second time.
  if (required.length === 0) return false;

  const rows = readRows(context, head);

  if (rows === undefined) return false;

  const stuck = required.filter((name) => stateOf(rows, name) === 'pending');

  // The last one finished as the wait gave up.
  if (stuck.length === 0) return true;

  const runs = stuckRuns(rows, stuck);
  const isRerun = runs.length > 0 && (await rerunAll(context, runs));

  logEvent(context, {isRerun, kind: 'ci-rerun', runs, stuck});

  return isRerun;
};
