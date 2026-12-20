/** A run's files: batches in, accepted answers out, and an event line before and after each call. */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {parseJson} from '../audit/step-helpers.js';

/** What some calls did, and what they cost. */
export type Measured = {units: number; usd: number};

export type Spend = {
  /** The stages with an accepted answer. */
  answeredStages: Set<string>;
  /** The answered batches whose cost is known. */
  batchesByStage: Record<string, number>;
  /** The claims the gate dropped from the rows it took and the rows it rejected. */
  droppedClaims: number;
  /** The dearest call of each stage that reported its cost. */
  highestByStage: Record<string, number>;
  /** What the calls that reported a cost did and cost: all a rate is taken from. */
  measuredByStage: Record<string, Measured>;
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
  /** The claims the gate dropped from the rows it took. */
  dropped?: number;
  /** The call reported no cost, so it is charged all it had reserved. */
  isCostAssumed?: boolean;
  isOk: boolean;
  /** The claims each rejected row lost, by its id. A later answer's count replaces it. */
  lost?: Record<string, number>;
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

  const held = effects.readFile(eventsFile(runFolder)) ?? '';
  // An append cut off before its newline must not take this line with it.
  const lineStart = held === '' || held.endsWith('\n') ? '' : '\n';

  effects.appendFile(
    eventsFile(runFolder),
    `${lineStart}${JSON.stringify({at: effects.now().toISOString(), ...event})}\n`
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
  {batch, costUsd, dropped = 0, isCostAssumed, isOk, stage, units}: CallEvent
): void => {
  addTo(spend.usdByBatch, batch, costUsd);
  addTo(spend.usdByStage, stage, costUsd);
  spend.droppedClaims += dropped;

  if (isOk) {
    spend.answeredStages.add(stage);
    addTo(spend.unitsByStage, stage, units);
  }

  if (isCostAssumed === true) return;

  const measured = spend.measuredByStage[stage] ?? {units: 0, usd: 0};

  spend.highestByStage[stage] = Math.max(
    spend.highestByStage[stage] ?? 0,
    costUsd
  );
  spend.measuredByStage[stage] = {
    units: measured.units + (isOk ? units : 0),
    usd: measured.usd + costUsd,
  };

  // A batch whose rejected rows were asked again has several events.
  if (isOk && !counted.has(batch)) {
    counted.add(batch);
    addTo(spend.batchesByStage, stage, 1);
  }
};

// The file is read many times in a run; each bad line is named once.
const reported = new Set<string>();

/**
 * A line a full disk or a kill cut off is skipped. The call it recorded keeps
 * its reservation open, so `chargeUnfinishedCalls` still charges it.
 */
const readEvents = (effects: Effects, runFolder: string): RunEvent[] => {
  const file = eventsFile(runFolder);

  return (effects.readFile(file) ?? '')
    .split('\n')
    .flatMap((line, index): RunEvent[] => {
      if (line === '') return [];

      try {
        return [JSON.parse(line) as RunEvent];
      } catch {
        const place = `${file}:${index + 1}`;

        if (!reported.has(place)) {
          reported.add(place);
          process.stderr.write(`truth: skipped an unreadable line, ${place}\n`);
        }

        return [];
      }
    });
};

/** What the run has spent, summed from its events so a resume starts from the same figure. */
export const readSpend = (effects: Effects, runFolder: string): Spend => {
  const spend: Spend = {
    answeredStages: new Set(),
    batchesByStage: {},
    droppedClaims: 0,
    highestByStage: {},
    measuredByStage: {},
    totalUsd: 0,
    unitsByStage: {},
    usdByBatch: {},
    usdByStage: {},
  };
  const counted = new Set<string>();
  // Keyed by batch and row, so a row emptied twice counts its claims once.
  const lost = new Map<string, number>();

  for (const event of readEvents(effects, runFolder)) {
    // A reservation is not spend: the call's own event carries the cost.
    if (!('reservedUsd' in event)) {
      spend.totalUsd += event.costUsd;

      if ('batch' in event) {
        addCall(spend, counted, event);

        for (const [row, claims] of Object.entries(event.lost ?? {})) {
          lost.set(`${event.batch}\n${row}`, claims);
        }
      }
    }
  }

  for (const claims of lost.values()) spend.droppedClaims += claims;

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

  for (const {batch, call, reservedUsd, stage} of open.values()) {
    recordEvent(effects, runFolder, {
      batch,
      call,
      costUsd: reservedUsd,
      isCostAssumed: true,
      isOk: false,
      problem: 'the process ended before the call did',
      stage,
      units: 0,
    });
  }
};

/** A folder no call has used, so an answer left by one that was cut off is never read. */
export const newCallFolder = (
  {effects, runFolder}: {effects: Effects; runFolder: string},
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
