/** A run's files: batches in, accepted answers out, and an event line before and after each call. */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {parseJson} from '../audit/step-helpers.js';

export type Spend = {
  /** The kinds of call with an accepted answer. */
  answeredKinds: Set<string>;
  batchesByStage: Record<string, number>;
  /** The dearest call of each kind that reported its cost. */
  highestByKind: Record<string, number>;
  totalUsd: number;
  unitsByStage: Record<string, number>;
  usdByBatch: Record<string, number>;
  usdByStage: Record<string, number>;
};

type CallEvent = {
  at: string;
  batch: string;
  /** Names the reservation this call's cost replaces. */
  call?: string;
  costUsd: number;
  /** The call reported no cost, so it is charged all it had reserved. */
  isCostAssumed?: boolean;
  isOk: boolean;
  kind: string;
  /** Why an answer was not accepted. */
  problem?: string;
  stage: string;
  units: number;
};

type ChargeEvent = {at: string; costUsd: number; for: string; kind: 'charge'};

/** Written before a call starts, so a killed process still leaves what it may spend. */
type ReserveEvent = {
  at: string;
  batch: string;
  call: string;
  kind: string;
  reservedUsd: number;
  stage: string;
};

type RunEvent = CallEvent | ChargeEvent | ReserveEvent;

const eventsFile = (runFolder: string): string =>
  path.join(runFolder, 'events.jsonl');

export const readJson = (effects: Effects, file: string): unknown => {
  const text = effects.readFile(file);

  return text === undefined ? undefined : parseJson(text);
};

export const writeJson = (
  effects: Effects,
  file: string,
  value: unknown
): void => {
  effects.mkdir(path.dirname(file));
  effects.writeFile(file, JSON.stringify(value));
};

type Answer = {
  /** The ids of rows given up on when the batch closed. */
  missing?: readonly unknown[];
  /** The accepted rows. */
  rows: readonly unknown[];
  /** The ids of rows still to be asked again. */
  unanswered: readonly unknown[];
};

const answerFile = (runFolder: string, batch: string): string =>
  path.join(runFolder, 'out', `${batch}.json`);

/** All a batch has stored, or nothing while it has no answer. */
export const readStored = (
  effects: Effects,
  runFolder: string,
  batch: string
): Answer | undefined =>
  readJson(effects, answerFile(runFolder, batch)) as Answer | undefined;

/** The rows a batch has had accepted, or nothing while it has no answer. */
export const readAnswer = <Row>(
  effects: Effects,
  runFolder: string,
  batch: string
): Row[] | undefined =>
  readStored(effects, runFolder, batch)?.rows as Row[] | undefined;

/** Keeps a batch's accepted rows, which it still owes, and which it closed without. */
export const writeAnswer = (
  effects: Effects,
  runFolder: string,
  {batch, missing = [], rows, unanswered}: Answer & {batch: string}
): void => {
  const answer: Answer = {missing, rows, unanswered};

  writeJson(effects, answerFile(runFolder, batch), answer);
};

export const recordEvent = (
  effects: Effects,
  runFolder: string,
  event:
    Omit<CallEvent, 'at'> | Omit<ChargeEvent, 'at'> | Omit<ReserveEvent, 'at'>
): void => {
  effects.mkdir(runFolder);
  effects.appendFile(
    eventsFile(runFolder),
    `${JSON.stringify({at: effects.now().toISOString(), ...event})}\n`
  );
};

const addTo = (
  sums: Record<string, number>,
  key: string,
  value: number
): void => {
  sums[key] = (sums[key] ?? 0) + value;
};

const addCall = (
  spend: Spend,
  counted: Set<string>,
  {batch, costUsd, isCostAssumed, isOk, kind, stage, units}: CallEvent
): void => {
  addTo(spend.usdByBatch, batch, costUsd);
  addTo(spend.usdByStage, stage, costUsd);

  if (isCostAssumed !== true) {
    spend.highestByKind[kind] = Math.max(
      spend.highestByKind[kind] ?? 0,
      costUsd
    );
  }

  if (!isOk) return;

  spend.answeredKinds.add(kind);
  addTo(spend.unitsByStage, stage, units);

  // A batch whose rejected rows were asked again has several events.
  if (!counted.has(batch)) {
    counted.add(batch);
    addTo(spend.batchesByStage, stage, 1);
  }
};

const readEvents = (effects: Effects, runFolder: string): RunEvent[] =>
  (effects.readFile(eventsFile(runFolder)) ?? '')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as RunEvent);

/** What the run has spent, summed from its events so a resume starts from the same figure. */
export const readSpend = (effects: Effects, runFolder: string): Spend => {
  const spend: Spend = {
    answeredKinds: new Set(),
    batchesByStage: {},
    highestByKind: {},
    totalUsd: 0,
    unitsByStage: {},
    usdByBatch: {},
    usdByStage: {},
  };
  const counted = new Set<string>();

  for (const event of readEvents(effects, runFolder)) {
    // A reservation is not spend: the call's own event carries the cost.
    if (!('reservedUsd' in event)) {
      spend.totalUsd += event.costUsd;

      if ('batch' in event) addCall(spend, counted, event);
    }
  }

  return spend;
};

/**
 * Charges each call that was reserved and never recorded all it had reserved.
 * For use only while no call of this run is in flight.
 */
export const chargeUnfinishedCalls = (
  effects: Effects,
  runFolder: string
): void => {
  const open = new Map<string, ReserveEvent>();

  for (const event of readEvents(effects, runFolder)) {
    if ('reservedUsd' in event) open.set(event.call, event);
    else if ('batch' in event) open.delete(event.call ?? '');
  }

  for (const {batch, call, kind, reservedUsd, stage} of open.values()) {
    recordEvent(effects, runFolder, {
      batch,
      call,
      costUsd: reservedUsd,
      isCostAssumed: true,
      isOk: false,
      kind,
      problem: 'the process ended before the call did',
      stage,
      units: 0,
    });
  }
};
