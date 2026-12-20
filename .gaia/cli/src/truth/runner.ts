/**
 * Runs a list of batches, three at a time, in order. It decides before every
 * call whether the run may go on; Claude never does. Accepted answers stay on
 * disk, so running the same list again picks up where it stopped.
 */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {snapshotTree} from '../audit/model.js';
import {killLiveChildren} from '../audit/supervise.js';
import type {ChildRegistry} from '../audit/supervise.js';
import {
  answeredSoFar,
  dropCounts,
  idOf,
  keepAccepted,
  rowsToAskAgain,
} from './batch-answers.js';
import {admitCall, projectRunFinding} from './budget.js';
import {callModel} from './call.js';
import type {Model} from './call.js';
import {holdForUsage, refusedStop, stopRun} from './progress.js';
import type {Progress, Stop} from './progress.js';
import type {Spend} from './run-store.js';
import {
  chargeUnfinishedCalls,
  newCallFolder,
  readSpend,
  recordEvent,
} from './run-store.js';
import type {GateResult} from './types.js';
import {fillFiveHourWindow} from './usage.js';
import type {WindowReset} from './usage.js';

export type Batch = {
  /** The file stem under `briefs/`. */
  brief: string;
  gate: (asked: readonly unknown[], answer: unknown) => GateResult<unknown>;
  id: string;
  input: readonly unknown[];
  model: Model;
  /** The tree it judges. */
  root: string;
  /** Batches of one stage cost alike. */
  stage: string;
  /** What the cost rate counts of some input rows: claims, or thousands of words. */
  unitsOf: (rows: readonly unknown[]) => number;
};

export type RunContext = {
  children: ChildRegistry;
  effects: Effects;
  /** The maintainer saw the projection and said to go on. */
  isPastProjection: boolean;
  limitUsd: number;
  repoRoot: string;
  runFolder: string;
  /**
   * Every stage the projection counts, started or not. Read at each check,
   * since a batch that closes with rows missing leaves less to pay for.
   */
  stages: () => readonly StagePlan[];
};

export type StagePlan = {id: string; priorRate: number; totalUnits: number};

type RunResult = {missing: string[]; stop?: Stop};

const MOST_CALLS_AT_ONCE = 3;

/** One retry: a second failure is the batch's fault, not chance. */
const MOST_ATTEMPTS = 2;

// Three batches in a row failing both attempts is a broken setup, not bad luck.
const MOST_FAILED_IN_A_ROW = 3;

const projectionStop = (
  {isPastProjection, limitUsd, stages}: RunContext,
  spend: Spend
): Stop | undefined => {
  if (isPastProjection) return undefined;

  // Asked before every call, so a run started again does not get past a stop
  // without the flag.
  // Settling and hand charges stay out: counted here, they would stop a resumed
  // run short of the settling its own limit still has room for. Admission counts
  // them, and its `budget` stop goes on to settling.
  const projectedUsd = projectRunFinding(stages(), spend);

  return projectedUsd > limitUsd ?
      {
        detail: `finding would cost $${projectedUsd}, past the $${limitUsd} limit`,
        reason: 'projection',
      }
    : undefined;
};

type Attempt = {asked: readonly unknown[]; reserveUsd: number};

type Attempted = {
  /** Set when the five-hour limit refused the call, which is no fault of the batch. */
  fiveHourReset?: WindowReset;
  /** The call itself did not fail, whatever the gate made of its answer. */
  isAnswered: boolean;
  result: GateResult<unknown>;
};

const runAttempt = async (
  context: RunContext,
  batch: Batch,
  {asked, reserveUsd}: Attempt
): Promise<Attempted | Stop> => {
  const {effects, runFolder} = context;
  const before = snapshotTree(effects, batch.root);
  const folder = newCallFolder(context, batch.id);
  const call = path.relative(runFolder, folder);

  recordEvent(effects, runFolder, {
    batch: batch.id,
    call,
    reservedUsd: reserveUsd,
    stage: batch.stage,
  });

  const outcome = await callModel(context, {
    brief: batch.brief,
    folder,
    input: asked,
    model: batch.model,
    mostUsd: reserveUsd,
    root: batch.root,
  });
  const checked: GateResult<unknown> =
    outcome.problem === undefined ?
      batch.gate(asked, outcome.answer)
    : {isOk: false, problem: outcome.problem};
  const problem =
    checked.isOk ?
      checked.rejected.map((row) => `${row.id} ${row.problem}`).join('; ')
    : checked.problem;
  const askedAgain = new Set(rowsToAskAgain(asked, checked));
  const answered = asked.filter((row) => !askedAgain.has(row));
  // An answer from a moved tree is thrown away: its units and drop counts too.
  const isTreeChanged = snapshotTree(effects, batch.root) !== before;
  const isKept = checked.isOk && !isTreeChanged;

  recordEvent(effects, runFolder, {
    batch: batch.id,
    call,
    costUsd: outcome.costUsd,
    isOk: isKept,
    stage: batch.stage,
    units: isKept ? batch.unitsOf(answered) : 0,
    ...(outcome.isCostAssumed && {isCostAssumed: true}),
    ...(problem !== '' && {problem}),
    ...(!isTreeChanged && dropCounts(checked)),
  });

  if (isTreeChanged) {
    return {detail: `${batch.root} changed during ${batch.id}`, reason: 'tree'};
  }

  return outcome.isRateLimited && outcome.fiveHourReset === undefined ?
      refusedStop(batch.id)
    : {
        fiveHourReset: outcome.fiveHourReset,
        isAnswered: outcome.problem === undefined,
        result: checked,
      };
};

/** An admitted call's money is reserved on return, so the caller releases it. */
const admit = async (
  context: RunContext,
  progress: Progress,
  batch: Batch
): Promise<number | Stop> => {
  const stop =
    projectionStop(context, readSpend(context.effects, context.runFolder)) ??
    (await holdForUsage(context, progress));

  if (stop !== undefined) return stop;

  // Another call may have stopped the run while this one waited.
  if (progress.stop !== undefined) return progress.stop;

  // Read again: other calls may have ended while this one waited.
  const spend = readSpend(context.effects, context.runFolder);
  const {isAdmitted, reserveUsd} = admitCall({
    answeredStages: spend.answeredStages,
    highestByStage: spend.highestByStage,
    limitUsd: context.limitUsd,
    reservedUsd: progress.reservedUsd,
    spentUsd: spend.totalUsd,
    stage: batch.stage,
  });

  if (!isAdmitted) {
    return {
      detail: `$${spend.totalUsd.toFixed(2)} is spent and the next call could pass the $${context.limitUsd} limit`,
      reason: 'budget',
    };
  }

  // No await since the check, so no other call is admitted on the same money.
  progress.reservedUsd += reserveUsd;

  return reserveUsd;
};

/**
 * One admitted call. Refused on the five-hour limit, it waits for the reset and
 * asks once more; a second refusal means the reset did not help, so the run stops.
 */
const callOnce = async (
  context: RunContext,
  progress: Progress,
  {
    asked,
    batch,
    hasWaited = false,
  }: {asked: readonly unknown[]; batch: Batch; hasWaited?: boolean}
): Promise<Attempted | Stop> => {
  const reserveUsd = await admit(context, progress, batch);

  if (typeof reserveUsd !== 'number') return reserveUsd;

  const attempted = await runAttempt(context, batch, {asked, reserveUsd});

  progress.reservedUsd -= reserveUsd;

  if ('reason' in attempted || attempted.fiveHourReset === undefined) {
    return attempted;
  }

  if (hasWaited) return refusedStop(batch.id);

  fillFiveHourWindow(context, attempted.fiveHourReset);

  return callOnce(context, progress, {asked, batch, hasWaited: true});
};

const countFailure = (progress: Progress, batch: Batch): void => {
  progress.failedInARow += 1;

  if (progress.failedInARow >= MOST_FAILED_IN_A_ROW) {
    stopRun(progress, {
      detail: `${MOST_FAILED_IN_A_ROW} batches in a row failed twice, last ${batch.id}`,
      reason: 'failures',
    });
  }
};

/** Closes a batch after its last call, or leaves what it still owes for the next run. */
const settleBatch = (
  context: RunContext,
  progress: Progress,
  {
    accepted,
    batch,
    emptiedAnswers,
    isEveryCallAnswered,
    isProgress,
    left,
  }: {
    accepted: readonly unknown[];
    batch: Batch;
    /** Answers of this run the gate took and kept no row of. */
    emptiedAnswers: number;
    /** No call of this run failed. */
    isEveryCallAnswered: boolean;
    /** Some call of this run had a row accepted. */
    isProgress: boolean;
    left: readonly unknown[];
  }
): void => {
  // An extraction whose every range was emptied by both answers is closed with
  // them unread: asking again would pay for the same answer on each later run.
  const isAllEmptied =
    batch.stage === 'extract' &&
    accepted.length === 0 &&
    emptiedAnswers === MOST_ATTEMPTS;

  // An all-emptied extraction counts as a failure, though it closes.
  if (left.length === 0 || isProgress) progress.failedInARow = 0;
  else countFailure(progress, batch);

  // The stored answer names the rows still owed; with none stored, all are.
  if (
    left.length > 0 &&
    !isAllEmptied &&
    (accepted.length === 0 || !isEveryCallAnswered)
  ) {
    progress.missing.push(batch.id);

    return;
  }

  // Rows two answers left rejected are reported, not asked for again.
  keepAccepted(context, batch, {accepted, missing: left});
  progress.missing.push(...left.map((row) => `${batch.id}:${idOf(row)}`));
};

const runBatch = async (
  context: RunContext,
  progress: Progress,
  batch: Batch
): Promise<void> => {
  const {accepted, left} = answeredSoFar(context, batch);
  const keptBefore = accepted.length;
  let asked = left;
  let isEveryCallAnswered = true;
  let emptiedAnswers = 0;

  for (let number = 1; number <= MOST_ATTEMPTS; number += 1) {
    // eslint-disable-next-line no-await-in-loop -- the retry's reservation counts what the first attempt spent, and it asks only for what that one left rejected
    const attempted = await callOnce(context, progress, {asked, batch});

    if ('reason' in attempted) {
      stopRun(progress, attempted);

      return;
    }

    const {isAnswered, result} = attempted;

    isEveryCallAnswered &&= isAnswered;

    if (result.isOk) {
      if (result.rows.length === 0) emptiedAnswers += 1;
      accepted.push(...result.rows);
      asked = rowsToAskAgain(asked, result);

      if (asked.length === 0) break;

      keepAccepted(context, batch, {accepted, unanswered: asked});
    }
  }

  settleBatch(context, progress, {
    accepted,
    batch,
    emptiedAnswers,
    isEveryCallAnswered,
    isProgress: accepted.length > keptBefore,
    left: asked,
  });
};

/** Runs every batch that still owes rows. */
export const runBatches = async (
  context: RunContext,
  batches: readonly Batch[]
): Promise<RunResult> => {
  const {children, effects, runFolder} = context;

  // One process works a run at a time, so no call is in flight yet.
  chargeUnfinishedCalls(effects, runFolder);

  const waiting = batches.filter(
    (batch) => answeredSoFar(context, batch).left.length > 0
  );
  const progress: Progress = {
    failedInARow: 0,
    missing: [],
    reservedUsd: 0,
    waits: new Set(),
  };
  const removeHandler = effects.onSignal((signal) => {
    stopRun(progress, {detail: `stopped by ${signal}`, reason: 'signal'});
    killLiveChildren({children, effects}, signal);
  });

  const work = async (): Promise<void> => {
    let batch = waiting.shift();

    while (batch !== undefined && progress.stop === undefined) {
      // eslint-disable-next-line no-await-in-loop -- each worker takes its next batch when the last is done, which caps the calls at once
      await runBatch(context, progress, batch);
      batch = waiting.shift();
    }
  };

  // A worker that throws stops the others, and the run waits for them: a call
  // left going would spend after the command had given up its lock.
  const workUntilStopped = async (): Promise<void> => {
    try {
      await work();
    } catch (error: unknown) {
      stopRun(progress, {detail: 'a batch threw', reason: 'failures'});

      throw error;
    }
  };

  try {
    const ended = await Promise.allSettled(
      Array.from({length: MOST_CALLS_AT_ONCE}, workUntilStopped)
    );
    const failed = ended.find((outcome) => outcome.status === 'rejected');

    if (failed !== undefined) throw failed.reason;
  } finally {
    removeHandler();
  }

  return {missing: progress.missing, stop: progress.stop};
};
