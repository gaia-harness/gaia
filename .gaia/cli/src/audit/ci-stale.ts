/**
 * Required checks GitHub never marked finished: it can end an Actions job and
 * leave its check `in_progress`, with or without a conclusion, and no wait then
 * sees that check finish. A new attempt of the job gets a check of its own.
 */
import {AuditStop, unfinishedPark} from './audit-stop.js';
import {readRows} from './ci-checks.js';
import type {CheckRow} from './ci-checks.js';
import {readRequiredNames} from './ci-required.js';
import {attemptOf, isStopped, runGh} from './ci-rerun.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {sleep} from './step-helpers.js';

export type StaleCheck = {job: string; name: string; run: string};

/** What one CI wait has done about stale checks. */
export type StaleReruns = {
  /** The wait was repeated for a stale check that had finished by the time it was read. */
  isReread: boolean;
  /** The checks whose job was started again. */
  names: Set<string>;
};

// As long as the wait script puts between its two reads.
const STALE_CHECK_SPACING_SECONDS = 120;

/**
 * The `required` checks among `rows` still unfinished although their Actions run
 * has ended. GitHub lags by seconds on every job, so only a check that two reads
 * some minutes apart both show is stale.
 */
export const staleChecks = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  rows: readonly CheckRow[],
  required: readonly string[]
): StaleCheck[] => {
  const pending = rows
    .filter(({name, state}) => state === 'pending' && required.includes(name))
    .flatMap(({name, url}) => {
      const [, run, job] = /\/actions\/runs\/(\d+)\/job\/(\d+)/.exec(url) ?? [];

      return run === undefined || job === undefined ? [] : [{job, name, run}];
    });
  const ended = new Set(
    [...new Set(pending.map(({run}) => run))].filter(
      (run) => attemptOf(context, run)?.isCompleted === true
    )
  );

  return pending.filter(({run}) => ended.has(run));
};

/** What is wrong with each check, and the command that starts its job again. */
export const describeStale = (stale: readonly StaleCheck[]): string => {
  const isRunShared = new Set(stale.map(({run}) => run)).size < stale.length;
  const described = stale
    .map(
      ({job, name, run}) =>
        `GitHub still lists required check ${name} as running although its Actions run ${run} has ended; start the job again with \`gh run rerun --job ${job}\``
    )
    .join('; ');

  return isRunShared ?
      `${described} (GitHub restarts one job of a run at a time)`
    : described;
};

// Starts the job of each stale check again, one job of a run at a time: GitHub
// refuses a second while that run is going, so its other checks wait for a
// later read. Parks when GitHub refuses, or when one of these checks was
// started again before.
const rerunStaleChecks = (
  context: FlowContext,
  stale: readonly StaleCheck[],
  {names}: StaleReruns
): void => {
  const restartedRuns = new Set<string>();
  const restarted: string[] = [];
  const left: StaleCheck[] = [];
  const waiting: string[] = [];

  for (const check of stale) {
    const {job, name, run} = check;

    if (names.has(name)) {
      left.push(check);
    } else if (restartedRuns.has(run)) {
      waiting.push(name);
    } else if (runGh(context, 'rerun', '--job', job).isOk) {
      restartedRuns.add(run);
      restarted.push(name);
    } else {
      left.push(check);
    }
  }

  logEvent(context, {
    checks: stale,
    kind: 'ci-rerun-stale',
    notRestarted: left.map(({name}) => name),
    waiting,
  });

  if (left.length > 0) {
    throw unfinishedPark(
      `CI did not finish: ${describeStale(left)}, then run the audit again`
    );
  }

  context.stage?.('Restarting a CI job GitHub left unfinished');

  for (const name of restarted) names.add(name);
};

/**
 * Starts again what the wait script found stale, once each. The script does not
 * hand over which checks it confirmed, so they are confirmed here by two reads.
 */
export const settleStale = async (
  context: FlowContext,
  head: string,
  reruns: StaleReruns
): Promise<void> => {
  const required = readRequiredNames(context);

  const readStale = (): StaleCheck[] => {
    const rows = required && readRows(context, head, required);

    if (required === undefined || rows === undefined) {
      throw unfinishedPark('CI did not finish');
    }

    return staleChecks(context, rows, required);
  };

  let stale = readStale();

  if (stale.length > 0) {
    const suspects = new Set(stale.map(({job}) => job));

    await sleep(context, STALE_CHECK_SPACING_SECONDS * 1000);

    if (isStopped(context)) {
      throw new AuditStop('interrupted', 'the CI wait was stopped');
    }

    stale = readStale().filter(({job}) => suspects.has(job));
  }

  if (stale.length > 0) {
    rerunStaleChecks(context, stale, reruns);
  } else if (reruns.isReread) {
    throw unfinishedPark('CI did not finish');
  } else {
    reruns.isReread = true;
  }
};

/**
 * For a loop that reads the rows every `intervalSeconds`: a function that takes
 * each read's rows and says whether it started a stale check's job again.
 */
export const watchStale = (
  context: FlowContext,
  {
    intervalSeconds,
    required,
    reruns,
  }: {
    intervalSeconds: number;
    required: readonly string[];
    reruns: StaleReruns;
  }
): ((rows: readonly CheckRow[]) => boolean) => {
  let reads = 0;
  let suspects: StaleCheck[] = [];

  return (rows) => {
    const isDue = (reads * intervalSeconds) % STALE_CHECK_SPACING_SECONDS === 0;

    reads += 1;

    if (!isDue) return false;

    const now = staleChecks(context, rows, required);
    const stale = now.filter(({job}) =>
      suspects.some((suspect) => suspect.job === job)
    );

    suspects = now;

    if (stale.length === 0) return false;

    rerunStaleChecks(context, stale, reruns);

    return true;
  };
};
