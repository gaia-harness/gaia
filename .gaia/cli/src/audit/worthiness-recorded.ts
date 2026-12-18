/**
 * The tests the worthiness step recorded as left unfixed, read back from the
 * run folder so each keeps its row in the summary comment. The step's settle
 * and defer append one row per path and line to `recorded-residuals.jsonl`,
 * and its prune drops a row once its test is deleted or rewritten, so after a
 * prune, or on the prose tier, whose changes rewrite no test, that file is the
 * one record of which test-value rows still stand.
 */
import path from 'node:path';
import type {FlowContext, Leftover} from './state.js';
import {isRecord, lines, parseJson} from './step-helpers.js';

/** The leftover class every test-value row carries, before its route. */
const WORTHINESS_CLASS_PREFIX = 'worthiness/';

// The class a recorded row takes when no earlier run named its route: the
// file keeps the reason, not the verdict that led to it.
const RECORDED_CLASS = `${WORTHINESS_CLASS_PREFIX}residual`;

type RecordedRow = {
  fullName: string;
  line: number;
  path: string;
  reason: string;
};

const isWorthinessRow = (entry: Leftover): boolean =>
  entry.class.startsWith(WORTHINESS_CLASS_PREFIX);

const isSamePlace = (
  entry: Pick<Leftover, 'line' | 'path'>,
  row: RecordedRow
): boolean => entry.path === row.path && entry.line === row.line;

const parseRow = (line: string): RecordedRow | undefined => {
  const row = parseJson(line);

  return (
      isRecord(row) &&
        row.source === 'worthiness' &&
        typeof row.path === 'string' &&
        row.path !== '' &&
        Number.isInteger(row.line) &&
        (row.line as number) > 0 &&
        typeof row.fullName === 'string' &&
        typeof row.reason === 'string'
    ) ?
      {
        fullName: row.fullName,
        line: row.line as number,
        path: row.path,
        reason: row.reason,
      }
    : undefined;
};

/**
 * Gives each recorded test its row, once: after the step's prune, or on the
 * prose tier. A carried
 * test-value row the file no longer holds is dropped, and one it still holds
 * keeps the class and summary its earlier run gave it, so its debt key holds.
 * With no file in the run folder (another clone ran the earlier pass),
 * nothing carried is dropped.
 */
export const recoverRecordedTests = (context: FlowContext): void => {
  const text = context.effects.readFile(
    path.join(context.runFolder, 'recorded-residuals.jsonl')
  );

  if (text === undefined) return;

  const {state} = context;
  const plan = state.tier?.tier === 'full' ? undefined : state.tier;
  const carried = [
    ...(state.earlierLeftovers ?? []),
    ...(plan?.leftovers ?? []),
  ].filter(isWorthinessRow);

  if (state.earlierLeftovers !== undefined) {
    state.earlierLeftovers = state.earlierLeftovers.filter(
      (entry) => !isWorthinessRow(entry)
    );
  }

  const rows = lines(text).flatMap((line) => parseRow(line) ?? []);

  // One row per path and line, as the step keeps them: a test this pass
  // raised again is already listed.
  const unlisted = rows.filter(
    (row) =>
      !state.leftovers.some(
        (entry) => isWorthinessRow(entry) && isSamePlace(entry, row)
      )
  );

  for (const row of unlisted) {
    const earlier = carried.find((entry) => isSamePlace(entry, row));

    state.leftovers.push(
      earlier ?? {
        class: RECORDED_CLASS,
        line: row.line,
        path: row.path,
        summary: `${row.fullName}: ${row.reason}`,
      }
    );
  }
};
