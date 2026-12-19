/** Turns a stage's planned rows into the calls the runner makes. */
import {batchClaims} from './batches.js';
import type {Batch} from './runner.js';
import type {PlannedBatch, Stage} from './stage-plan.js';

export const bySize =
  (size: number) =>
  <Row extends {path: string}>(rows: readonly Row[]): Row[][] =>
    batchClaims(rows, size);

/** Both judges do the same work, so their calls are of one kind and cost alike. */
export const kindOf = (stage: string): string =>
  stage.replace(/^second-/, 'judge-');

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
    kind: kindOf(stage),
    stage,
    units: unitsOf(rows),
  }));
};
