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
import {readAnswer, readSpend, recordEvent, writeJson} from './run-store.js';
import type {GateResult} from './types.js';
import {estimateWindows, parseWindows, usageHold} from './usage.js';
import type {UsageWindow} from './usage.js';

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

type RunResult = {missing: string[]; stop?: Stop};

type StagePlan = {id: string; priorRate: number; totalUnits: number};

type Stop = {
  detail: string;
  reason: 'budget' | 'failures' | 'projection' | 'signal' | 'tree' | 'usage';
};

const MOST_CALLS_AT_ONCE = 3;

/** One retry: a second failure is the batch's fault, not chance. */
const MOST_ATTEMPTS = 2;

// Three batches in a row failing both attempts is a broken setup, not bad luck.
const MOST_FAILED_IN_A_ROW = 3;

type Progress = {
  failedInARow: number;
  missing: string[];
  reading: {spentUsd: number; text: string; windows: UsageWindow[]};
  reservedUsd: number;
  stop?: Stop;
};

/** The reading as it was first seen, so spend since then can be added to it. */
const refreshReading = (
  {effects, repoRoot}: RunContext,
  progress: Progress,
  spentUsd: number
): void => {
  const text = effects.run(
    'bash',
    [path.join(repoRoot, '.gaia/scripts/rate-limits.sh'), 'windows'],
    {cwd: repoRoot}
  ).stdout;

  if (text !== progress.reading.text) {
    progress.reading = {spentUsd, text, windows: parseWindows(text)};
  }
};

const waitUntil = async (effects: Effects, seconds: number): Promise<void> =>
  new Promise((resolve) => {
    effects.setTimer(
      Math.max(0, seconds * 1000 - effects.now().getTime()),
      resolve
    );
  });

/** Holds through a five-hour reset; a full week stops the run instead. */
const holdForUsage = async (
  context: RunContext,
  progress: Progress
): Promise<Stop | undefined> => {
  const {effects, runFolder} = context;
  const spentUsd = readSpend(effects, runFolder).totalUsd;

  refreshReading(context, progress, spentUsd);

  const held = usageHold(
    estimateWindows({
      now: effects.now().getTime() / 1000,
      reading: progress.reading.windows,
      spentSinceUsd: spentUsd - progress.reading.spentUsd,
    })
  );

  if (held === undefined) return undefined;

  if (held.name === 'seven_day') {
    return {
      detail: `the weekly usage window is at ${held.percent}%; run the same command after ${held.resetsText}`,
      reason: 'usage',
    };
  }

  process.stderr.write(
    `truth: the five-hour usage window is at ${held.percent}%; waiting until ${held.resetsText}\n`
  );
  await waitUntil(effects, held.resetsAt);

  return undefined;
};

const projectionStop = (context: RunContext): Stop | undefined => {
  const {effects, isPastProjection, limitUsd, runFolder, stages} = context;
  const spend = readSpend(effects, runFolder);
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

type Attempt = {asked: readonly unknown[]; number: number; reserveUsd: number};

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

const runAttempt = async (
  context: RunContext,
  batch: Batch,
  {asked, number, reserveUsd}: Attempt
): Promise<GateResult<unknown> | Stop> => {
  const {effects, runFolder} = context;
  const before = snapshotTree(effects, batch.root);
  const outcome = await callModel(context, {
    brief: batch.brief,
    folder: path.join(runFolder, 'calls', batch.id, `${number}`),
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
    projectionStop(context) ?? (await holdForUsage(context, progress));

  if (stop !== undefined) return stop;

  const spend = readSpend(context.effects, context.runFolder);
  const {isAdmitted, reserveUsd} = admitCall({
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
    progress.stop ??= {
      detail: `${MOST_FAILED_IN_A_ROW} batches in a row failed twice, last ${batch.id}`,
      reason: 'failures',
    };
  }
};

/** Keeps the accepted rows in input order; a row still rejected is reported, not guessed. */
const settleAccepted = (
  {effects, runFolder}: RunContext,
  batch: Batch,
  accepted: readonly unknown[]
): void => {
  const order = new Map(batch.input.map((row, index) => [idOf(row), index]));
  const rows = accepted.toSorted(
    (a, b) => (order.get(idOf(a)) ?? 0) - (order.get(idOf(b)) ?? 0)
  );

  writeJson(effects, path.join(runFolder, 'out', `${batch.id}.json`), rows);
};

const runBatch = async (
  context: RunContext,
  progress: Progress,
  batch: Batch
): Promise<void> => {
  const accepted: unknown[] = [];
  let asked = batch.input;

  for (let number = 1; number <= MOST_ATTEMPTS; number += 1) {
    // eslint-disable-next-line no-await-in-loop -- the retry's reservation must count what the first attempt spent
    const admitted = await admit(context, progress, batch);

    if (typeof admitted !== 'number') progress.stop ??= admitted;

    // Read again after the wait: another call may have stopped the run.
    if (progress.stop !== undefined || typeof admitted !== 'number') return;

    progress.reservedUsd += admitted;

    // eslint-disable-next-line no-await-in-loop -- the second attempt asks only for what the first left rejected
    const result = await runAttempt(context, batch, {
      asked,
      number,
      reserveUsd: admitted,
    });

    progress.reservedUsd -= admitted;

    if ('reason' in result) {
      progress.stop ??= result;

      return;
    }

    if (result.isOk) {
      accepted.push(...result.rows);
      asked = rowsToAskAgain(asked, result);

      if (asked.length === 0) break;
    }
  }

  if (accepted.length === 0 && asked.length > 0) {
    settleFailure(progress, batch);

    return;
  }

  settleAccepted(context, batch, accepted);
  progress.failedInARow = 0;

  if (asked.length > 0) {
    progress.missing.push(
      ...asked.map((row) => `${batch.id}:${String(idOf(row))}`)
    );
  }
};

/** Runs every batch that has no accepted answer yet. */
export const runBatches = async (
  context: RunContext,
  batches: readonly Batch[]
): Promise<RunResult> => {
  const {children, effects, runFolder} = context;
  const waiting = batches.filter(
    (batch) => readAnswer(effects, runFolder, batch.id) === undefined
  );
  const progress: Progress = {
    failedInARow: 0,
    missing: [],
    reading: {spentUsd: 0, text: '', windows: []},
    reservedUsd: 0,
  };
  const removeHandler = effects.onSignal((signal) => {
    progress.stop ??= {detail: `stopped by ${signal}`, reason: 'signal'};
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
