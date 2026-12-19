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
import {admitCall, BATCHES_PER_PROJECTION, projectFinding} from './budget.js';
import {callModel} from './call.js';
import type {Model} from './call.js';
import {holdForUsage, stopRun} from './progress.js';
import type {Progress, Stop} from './progress.js';
import type {Spend} from './run-store.js';
import {
  readAnswer,
  readSpend,
  readUnanswered,
  recordEvent,
  writeAnswer,
} from './run-store.js';
import type {GateResult} from './types.js';

export type Batch = {
  /** The file stem under `briefs/`. */
  brief: string;
  gate: (asked: readonly unknown[], answer: unknown) => GateResult<unknown>;
  id: string;
  input: readonly unknown[];
  /** Batches of one kind cost alike. */
  kind: string;
  model: Model;
  /** The tree it judges. */
  root: string;
  stage: string;
  /** What the cost rate counts: claims, or thousands of words. */
  units: number;
};

export type RunContext = {
  children: ChildRegistry;
  effects: Effects;
  /** The maintainer saw the projection and said to go on. */
  isPastProjection: boolean;
  limitUsd: number;
  repoRoot: string;
  runFolder: string;
  /** Every stage the projection counts, started or not. */
  stages: readonly StagePlan[];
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
  const batches = Object.values(spend.batchesByStage).reduce(
    (sum, count) => sum + count,
    0
  );

  if (
    isPastProjection ||
    batches === 0 ||
    batches % BATCHES_PER_PROJECTION > 0
  ) {
    return undefined;
  }

  const projection = projectFinding({
    spentUsd: spend.totalUsd,
    stages: stages.map((stage) => ({
      ...stage,
      batchesDone: spend.batchesByStage[stage.id] ?? 0,
      doneUnits: spend.unitsByStage[stage.id] ?? 0,
      spentUsd: spend.usdByStage[stage.id] ?? 0,
    })),
  });

  return projection.isMeasured && projection.totalUsd > limitUsd ?
      {
        detail: `at the measured rate this would cost $${projection.totalUsd}, past the $${limitUsd} limit`,
        reason: 'projection',
      }
    : undefined;
};

type Attempt = {asked: readonly unknown[]; reserveUsd: number};

const idOf = (row: unknown): unknown => (row as {id?: unknown}).id;

/** The input rows the gate rejected; a rejected finding names no input row. */
const rowsToAskAgain = (
  asked: readonly unknown[],
  result: GateResult<unknown>
): readonly unknown[] => {
  const rejected = new Set<unknown>(
    result.isOk ? result.rejected.map(({id}) => id) : []
  );

  return asked.filter((row) => rejected.has(idOf(row)));
};

/** A folder no call has used, so an answer left by one that was cut off is never read. */
const newCallFolder = (
  {effects, runFolder}: RunContext,
  id: string
): string => {
  const folderOf = (number: number): string =>
    path.join(runFolder, 'calls', id, `${number}`);
  let number = 1;

  while (
    effects.readFile(path.join(folderOf(number), 'in.json')) !== undefined
  ) {
    number += 1;
  }

  return folderOf(number);
};

const runAttempt = async (
  context: RunContext,
  batch: Batch,
  {asked, reserveUsd}: Attempt
): Promise<GateResult<unknown> | Stop> => {
  const {effects, runFolder} = context;
  const before = snapshotTree(effects, batch.root);
  const outcome = await callModel(context, {
    brief: batch.brief,
    folder: newCallFolder(context, batch.id),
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
  const answered = asked.length - rowsToAskAgain(asked, checked).length;

  recordEvent(effects, runFolder, {
    batch: batch.id,
    costUsd: outcome.costUsd,
    isOk: checked.isOk,
    kind: batch.kind,
    stage: batch.stage,
    units: checked.isOk ? (batch.units * answered) / batch.input.length : 0,
    ...(outcome.isCostAssumed && {isCostAssumed: true}),
    ...(problem !== '' && {problem}),
  });

  if (snapshotTree(effects, batch.root) !== before) {
    return {detail: `${batch.root} changed during ${batch.id}`, reason: 'tree'};
  }

  return outcome.isRateLimited ?
      {
        detail: `the model refused ${batch.id} on a usage limit; run the same command after it resets`,
        reason: 'usage',
      }
    : checked;
};

const admit = async (
  context: RunContext,
  progress: Progress,
  batch: Batch
): Promise<number | Stop> => {
  const stop =
    projectionStop(context, readSpend(context.effects, context.runFolder)) ??
    (await holdForUsage(context, progress));

  if (stop !== undefined) return stop;

  // Read again: other calls may have ended while this one waited.
  const spend = readSpend(context.effects, context.runFolder);
  const {isAdmitted, reserveUsd} = admitCall({
    answeredKinds: spend.answeredKinds,
    highestByKind: spend.highestByKind,
    kind: batch.kind,
    limitUsd: context.limitUsd,
    reservedUsd: progress.reservedUsd,
    spentUsd: spend.totalUsd,
  });

  return isAdmitted ? reserveUsd : (
      {
        detail: `$${spend.totalUsd.toFixed(2)} is spent and the next call could pass the $${context.limitUsd} limit`,
        reason: 'budget',
      }
    );
};

const settleFailure = (progress: Progress, batch: Batch): void => {
  progress.missing.push(batch.id);
  progress.failedInARow += 1;

  if (progress.failedInARow >= MOST_FAILED_IN_A_ROW) {
    stopRun(progress, {
      detail: `${MOST_FAILED_IN_A_ROW} batches in a row failed twice, last ${batch.id}`,
      reason: 'failures',
    });
  }
};

/** Keeps the accepted rows in input order, and which rows are still to be asked again. */
const keepAccepted = (
  {effects, runFolder}: RunContext,
  batch: Batch,
  {
    accepted,
    unanswered,
  }: {accepted: readonly unknown[]; unanswered: readonly unknown[]}
): void => {
  // With nothing accepted, the batch has no answer to keep.
  if (accepted.length === 0 && unanswered.length > 0) return;

  const order = new Map(batch.input.map((row, index) => [idOf(row), index]));
  const rows = accepted.toSorted(
    (a, b) => (order.get(idOf(a)) ?? 0) - (order.get(idOf(b)) ?? 0)
  );

  writeAnswer(effects, runFolder, {
    batch: batch.id,
    rows,
    unanswered: unanswered.map((row) => idOf(row)),
  });
};

/** A run that stopped between a batch's attempts left part of its answer. */
const answeredSoFar = (
  {effects, runFolder}: RunContext,
  {id, input}: Batch
): {accepted: unknown[]; left: readonly unknown[]} => {
  const accepted = readAnswer(effects, runFolder, id) ?? [];
  const unanswered = new Set(readUnanswered(effects, runFolder, id));

  return {
    accepted: [...accepted],
    left:
      accepted.length === 0 ?
        input
      : input.filter((row) => unanswered.has(idOf(row))),
  };
};

const runBatch = async (
  context: RunContext,
  progress: Progress,
  batch: Batch
): Promise<void> => {
  const {accepted, left} = answeredSoFar(context, batch);
  let asked = left;

  for (let number = 1; number <= MOST_ATTEMPTS; number += 1) {
    // eslint-disable-next-line no-await-in-loop -- the retry's reservation must count what the first attempt spent
    const admitted = await admit(context, progress, batch);

    if (typeof admitted !== 'number') stopRun(progress, admitted);

    // Read again after the wait: another call may have stopped the run.
    if (progress.stop !== undefined || typeof admitted !== 'number') return;

    progress.reservedUsd += admitted;

    // eslint-disable-next-line no-await-in-loop -- the second attempt asks only for what the first left rejected
    const result = await runAttempt(context, batch, {
      asked,
      reserveUsd: admitted,
    });

    progress.reservedUsd -= admitted;

    if ('reason' in result) {
      stopRun(progress, result);

      return;
    }

    if (result.isOk) {
      accepted.push(...result.rows);
      asked = rowsToAskAgain(asked, result);

      if (asked.length === 0) break;

      keepAccepted(context, batch, {accepted, unanswered: asked});
    }
  }

  if (accepted.length === 0 && asked.length > 0) {
    settleFailure(progress, batch);

    return;
  }

  // A row rejected twice is reported, not asked for a third time.
  keepAccepted(context, batch, {accepted, unanswered: []});
  progress.failedInARow = 0;

  if (asked.length > 0) {
    progress.missing.push(
      ...asked.map((row) => `${batch.id}:${String(idOf(row))}`)
    );
  }
};

/** Runs every batch that has no whole answer yet. */
export const runBatches = async (
  context: RunContext,
  batches: readonly Batch[]
): Promise<RunResult> => {
  const {children, effects, runFolder} = context;
  const waiting = batches.filter(
    ({id}) =>
      readAnswer(effects, runFolder, id) === undefined ||
      readUnanswered(effects, runFolder, id).length > 0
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

  try {
    await Promise.all(Array.from({length: MOST_CALLS_AT_ONCE}, work));
  } finally {
    removeHandler();
  }

  return {missing: progress.missing, stop: progress.stop};
};
