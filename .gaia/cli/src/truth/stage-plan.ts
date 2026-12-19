/**
 * Each stage's batches, frozen on disk the first time they are made. A later
 * run only adds batches for rows no batch holds, so an accepted answer always
 * stays with the rows it was given for.
 */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {rowKey} from './batches.js';
import {readAnswer, readJson, readStored, writeJson} from './run-store.js';

/**
 * In the order they run. A model sees its stage's name in the paths it is given,
 * so `rejudge-late` does not say that it repeats the second look.
 */
export const STAGES = [
  'extract',
  'judge-prose',
  'wording',
  'judge-code',
  'rejudge-prose',
  'rejudge-late-prose',
  'confirm-prose',
  'rejudge-code',
  'rejudge-late-code',
  'confirm-code',
  'wording-check',
  // Calibration only: the findings a person marks, explained to them.
  'wording-context',
] as const;

export type PlannedBatch<Row> = {
  id: string;
  /** The batch's place in its stage, for the ids of what it finds. */
  number: string;
  rows: readonly Row[];
};

export type Stage = (typeof STAGES)[number];

type Keyed = {end?: number; id?: string; path: string; start?: number};

const planFile = (runFolder: string, stage: Stage): string =>
  path.join(runFolder, 'plan', `${stage}.json`);

const readRows = <Row>(
  effects: Effects,
  runFolder: string,
  stage: Stage
): Row[][] =>
  (readJson(effects, planFile(runFolder, stage)) as Row[][] | undefined) ?? [];

/** Whether the stage was ever planned, if only with nothing to ask. */
export const isPlanned = (
  effects: Effects,
  runFolder: string,
  stage: Stage
): boolean => readJson(effects, planFile(runFolder, stage)) !== undefined;

/** The batches planned so far. */
export const readPlan = <Row>(
  effects: Effects,
  runFolder: string,
  stage: Stage
): PlannedBatch<Row>[] =>
  readRows<Row>(effects, runFolder, stage).map((rows, index) => {
    const number = String(index + 1).padStart(3, '0');

    return {id: `${stage}-${number}`, number, rows};
  });

export const planStage = <Row extends Keyed>(
  effects: Effects,
  runFolder: string,
  {
    rows,
    split,
    stage,
  }: {
    rows: readonly Row[];
    split: (rows: readonly Row[]) => Row[][];
    stage: Stage;
  }
): PlannedBatch<Row>[] => {
  const planned = readRows<Row>(effects, runFolder, stage);
  const held = new Set(planned.flat().map((row) => rowKey(row)));
  const added = split(rows.filter((row) => !held.has(rowKey(row))));

  writeJson(effects, planFile(runFolder, stage), [...planned, ...added]);

  return readPlan(effects, runFolder, stage);
};

/** The planned rows a batch was closed without: this run does not ask for them again. */
export const closedRows = <Row extends Keyed>(
  effects: Effects,
  runFolder: string,
  stage: Stage
): Row[] =>
  readPlan<Row>(effects, runFolder, stage).flatMap(({id, rows}) => {
    const missing = new Set(readStored(effects, runFolder, id)?.missing);

    return rows.filter((row) => missing.has(rowKey(row)));
  });

/** The planned rows that have an accepted answer. */
export const answeredRows = <Row extends Keyed>(
  effects: Effects,
  runFolder: string,
  stage: Stage
): Row[] =>
  readPlan<Row>(effects, runFolder, stage).flatMap(({id, rows}) => {
    const stored = readStored(effects, runFolder, id);

    if (stored === undefined) return [];

    const without = new Set([...(stored.missing ?? []), ...stored.unanswered]);

    return rows.filter((row) => !without.has(rowKey(row)));
  });

/** Every accepted answer of some stages, by the id of the row it answers. */
export const answersById = <Row extends {id: string}>(
  effects: Effects,
  runFolder: string,
  stages: readonly Stage[]
): Map<string, Row> =>
  new Map(
    stages.flatMap((stage) =>
      readPlan(effects, runFolder, stage).flatMap(({id}) =>
        (readAnswer<Row>(effects, runFolder, id) ?? []).map(
          (row): [string, Row] => [row.id, row]
        )
      )
    )
  );
