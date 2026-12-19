/**
 * Each stage's batches, frozen on disk the first time they are made. A later
 * run only adds batches for rows no batch holds, so an accepted answer always
 * stays with the rows it was given for.
 */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {readAnswer, readJson, writeJson} from './run-store.js';

/** In the order they run. */
export const STAGES = [
  'extract',
  'judge-prose',
  'wording',
  'judge-code',
  'rejudge-prose',
  'confirm-prose',
  'rejudge-code',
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

const keyOf = ({end, id, path: file, start}: Keyed): string =>
  id ?? `${file}:${start}-${end}`;

const planFile = (runFolder: string, stage: Stage): string =>
  path.join(runFolder, 'plan', `${stage}.json`);

const readRows = <Row>(
  effects: Effects,
  runFolder: string,
  stage: Stage
): Row[][] =>
  (readJson(effects, planFile(runFolder, stage)) as Row[][] | undefined) ?? [];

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
  const held = new Set(planned.flat().map((row) => keyOf(row)));
  const added = split(rows.filter((row) => !held.has(keyOf(row))));

  writeJson(effects, planFile(runFolder, stage), [...planned, ...added]);

  return readPlan(effects, runFolder, stage);
};

/** The planned batches that have an accepted answer. */
export const answeredBatches = <Row>(
  effects: Effects,
  runFolder: string,
  stage: Stage
): PlannedBatch<Row>[] =>
  readPlan<Row>(effects, runFolder, stage).filter(
    ({id}) => readAnswer(effects, runFolder, id) !== undefined
  );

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
