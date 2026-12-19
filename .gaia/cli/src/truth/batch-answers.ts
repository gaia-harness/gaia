/** What a batch has kept of its answers, and which rows it still owes. */
import type {Effects} from '../audit/effects.js';
import {readStored, writeAnswer} from './run-store.js';
import type {GateResult} from './types.js';

type AskedBatch = {id: string; input: readonly unknown[]};

type Store = {effects: Effects; runFolder: string};

export const idOf = (row: unknown): unknown => (row as {id?: unknown}).id;

/** The input rows the gate rejected; a rejected finding names no input row. */
export const rowsToAskAgain = (
  asked: readonly unknown[],
  result: GateResult<unknown>
): readonly unknown[] => {
  const rejected = new Set<unknown>(
    result.isOk ? result.rejected.map(({id}) => id) : []
  );

  return asked.filter((row) => rejected.has(idOf(row)));
};

/** Keeps the accepted rows in input order, and which others are still to be asked again or given up on. */
export const keepAccepted = (
  {effects, runFolder}: Store,
  batch: AskedBatch,
  {
    accepted,
    missing = [],
    unanswered = [],
  }: {
    accepted: readonly unknown[];
    missing?: readonly unknown[];
    unanswered?: readonly unknown[];
  }
): void => {
  // With nothing accepted, the batch has no answer to keep.
  if (accepted.length === 0 && unanswered.length > 0) return;

  const order = new Map(batch.input.map((row, index) => [idOf(row), index]));
  const rows = accepted.toSorted(
    (a, b) => (order.get(idOf(a)) ?? 0) - (order.get(idOf(b)) ?? 0)
  );

  writeAnswer(effects, runFolder, {
    batch: batch.id,
    missing: missing.map((row) => idOf(row)),
    rows,
    unanswered: unanswered.map((row) => idOf(row)),
  });
};

/** What a batch has accepted, what it still owes, and the ids of the rows it was closed without. */
export const answeredSoFar = (
  {effects, runFolder}: Store,
  {id, input}: AskedBatch
): {
  accepted: unknown[];
  left: readonly unknown[];
  missing: readonly unknown[];
} => {
  const stored = readStored(effects, runFolder, id);
  const unanswered = new Set(stored?.unanswered);

  return {
    accepted: [...(stored?.rows ?? [])],
    left:
      stored === undefined ? input : (
        input.filter((row) => unanswered.has(idOf(row)))
      ),
    missing: stored?.missing ?? [],
  };
};
