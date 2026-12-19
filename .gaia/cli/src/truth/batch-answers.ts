/** What a batch has kept of its answers, and which rows it still owes. */
import type {Effects} from '../audit/effects.js';
import {rowKey} from './batches.js';
import {readStored, writeAnswer} from './run-store.js';
import type {GateResult} from './types.js';

type AskedBatch = {id: string; input: readonly unknown[]};

type Store = {effects: Effects; runFolder: string};

export const idOf = (row: unknown): string =>
  rowKey(row as Parameters<typeof rowKey>[0]);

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

/**
 * The claims an answer's event records as dropped: from the rows it took, and by
 * id from each row it rejected. A refused answer records none.
 */
export const dropCounts = (
  result: GateResult<unknown>
): {dropped?: number; lost?: Record<string, number>} =>
  result.isOk ?
    {
      dropped: result.dropped,
      lost: Object.fromEntries(
        result.rejected.flatMap(({dropped = 0, id}): [string, number][] =>
          dropped > 0 ? [[id, dropped]] : []
        )
      ),
    }
  : {};

/** Keeps the accepted rows, and which others are still to be asked again or given up on. */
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
  // With nothing accepted and rows still owed, there is no answer to keep.
  if (accepted.length === 0 && unanswered.length > 0) return;

  writeAnswer(effects, runFolder, {
    batch: batch.id,
    missing: missing.map((row) => idOf(row)),
    // As they came: a claim's id is its place here, so a later row goes last.
    rows: accepted,
    unanswered: unanswered.map((row) => idOf(row)),
  });
};

/**
 * What a batch has accepted, what it still owes, and the ids of the rows it was
 * closed without.
 */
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
