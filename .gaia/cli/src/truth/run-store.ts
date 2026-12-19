/** A run's files: batches in, accepted answers out, and one event line per call. */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {parseJson} from '../audit/step-helpers.js';

export type Spend = {
  batchesByStage: Record<string, number>;
  highestByKind: Record<string, number>;
  totalUsd: number;
  unitsByStage: Record<string, number>;
  usdByBatch: Record<string, number>;
  usdByStage: Record<string, number>;
};

type CallEvent = {
  at: string;
  batch: string;
  costUsd: number;
  isOk: boolean;
  kind: string;
  /** Why an answer was not accepted. */
  problem?: string;
  stage: string;
  units: number;
};

type ChargeEvent = {at: string; costUsd: number; for: string; kind: 'charge'};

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

/** An accepted batch's rows, or nothing while it is missing. */
export const readAnswer = <Row>(
  effects: Effects,
  runFolder: string,
  batch: string
): Row[] | undefined =>
  readJson(effects, path.join(runFolder, 'out', `${batch}.json`)) as
    Row[] | undefined;

export const recordEvent = (
  effects: Effects,
  runFolder: string,
  event: Omit<CallEvent, 'at'> | Omit<ChargeEvent, 'at'>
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

/** What the run has spent, summed from its events so a resume starts from the same figure. */
export const readSpend = (effects: Effects, runFolder: string): Spend => {
  const spend: Spend = {
    batchesByStage: {},
    highestByKind: {},
    totalUsd: 0,
    unitsByStage: {},
    usdByBatch: {},
    usdByStage: {},
  };

  const counted = new Set<string>();

  for (const line of (effects.readFile(eventsFile(runFolder)) ?? '').split(
    '\n'
  )) {
    if (line !== '') {
      const event = JSON.parse(line) as CallEvent | ChargeEvent;

      spend.totalUsd += event.costUsd;

      if ('batch' in event) {
        addTo(spend.usdByBatch, event.batch, event.costUsd);
        addTo(spend.usdByStage, event.stage, event.costUsd);
        spend.highestByKind[event.kind] = Math.max(
          spend.highestByKind[event.kind] ?? 0,
          event.costUsd
        );

        if (event.isOk) {
          // A batch whose rejected rows were asked again has two events.
          if (!counted.has(event.batch)) {
            counted.add(event.batch);
            addTo(spend.batchesByStage, event.stage, 1);
          }

          addTo(spend.unitsByStage, event.stage, event.units);
        }
      }
    }
  }

  return spend;
};
