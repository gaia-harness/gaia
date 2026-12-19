/** What a batch has kept of its answers, and which rows it still owes. */
import type {Effects} from '../audit/effects.js';
import {rowKey} from './batches.js';
import {readStored, recordEvent, writeAnswer} from './run-store.js';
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

/** The rows an answer had accepted; notes by row id the claims each rejected one lost. */
export const takeRows = (
  result: Extract<GateResult<unknown>, {isOk: true}>,
  lost: Map<string, number>
): readonly unknown[] => {
  for (const {dropped = 0, id} of result.rejected) lost.set(id, dropped);

  return result.rows;
};

/**
 * Keeps the accepted rows, and which others are still to be asked again or given
 * up on. The claims lost with a row given up on are counted here.
 */
export const keepAccepted = (
  {effects, runFolder}: Store,
  batch: AskedBatch,
  {
    accepted,
    lost,
    missing = [],
    unanswered = [],
  }: {
    accepted: readonly unknown[];
    lost?: ReadonlyMap<string, number>;
    missing?: readonly unknown[];
    unanswered?: readonly unknown[];
  }
): void => {
  const dropped = missing.reduce<number>(
    (sum, row) => sum + (lost?.get(idOf(row)) ?? 0),
    0
  );

  if (dropped > 0) {
    recordEvent(effects, runFolder, {dropped, for: batch.id, kind: 'dropped'});
  }

  // With nothing accepted and rows still owed, there is no answer to keep.
  if (accepted.length === 0 && unanswered.length > 0) return;

  // A later run may close the batch, so what each owed row lost is kept too.
  const owedLost = unanswered
    .map((row) => [idOf(row), lost?.get(idOf(row)) ?? 0] as const)
    .filter(([, count]) => count > 0);

  writeAnswer(effects, runFolder, {
    batch: batch.id,
    ...(owedLost.length > 0 && {lost: Object.fromEntries(owedLost)}),
    missing: missing.map((row) => idOf(row)),
    // As they came: a claim's id is its place here, so a later row goes last.
    rows: accepted,
    unanswered: unanswered.map((row) => idOf(row)),
  });
};

/**
 * What a batch has accepted, what it still owes and the claims those rows lost,
 * and the ids of the rows it was closed without.
 */
export const answeredSoFar = (
  {effects, runFolder}: Store,
  {id, input}: AskedBatch
): {
  accepted: unknown[];
  left: readonly unknown[];
  lost: Map<string, number>;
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
    lost: new Map(Object.entries(stored?.lost ?? {})),
    missing: stored?.missing ?? [],
  };
};
