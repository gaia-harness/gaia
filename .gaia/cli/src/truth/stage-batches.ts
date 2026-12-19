/** Turns a stage's planned rows into the calls the runner makes. */
import {batchClaims} from './batches.js';
import type {Batch} from './runner.js';
import type {PlannedBatch, Stage} from './stage-plan.js';

export const bySize =
  (size: number) =>
  <Row extends {path: string}>(rows: readonly Row[]): Row[][] =>
    batchClaims(rows, size);

export const toBatches = <Row>(
  planned: readonly PlannedBatch<Row>[],
  stage: Stage,
  shape: Pick<Batch, 'brief' | 'gate' | 'model' | 'root'> & {
    unitsOf?: (rows: readonly Row[]) => number;
  }
): Batch[] => {
  const {unitsOf = (rows) => rows.length, ...rest} = shape;

  return planned.map(({id, rows}) => ({
    ...rest,
    id,
    input: rows,
    kind:
      stage.startsWith('second-') ? stage.replace('second', 'judge') : stage,
    stage,
    units: unitsOf(rows),
  }));
};
