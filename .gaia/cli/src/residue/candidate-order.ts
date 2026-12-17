/**
 * Ordering, cursor and hold helpers for the residue candidate sweep: due-time,
 * the total merge order, the cursor skip, and the cursor and hold tokens of a
 * candidate. Pure; `compute-candidates.ts` composes them.
 */
import type {ResidueDisposition} from './attribution.js';
import {encodeHoldToken, encodeToken} from './token.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const AGE_THRESHOLD_DAYS = 30;

export type CandidateCursor = null | {
  line: number;
  path: string;
  pr_number: number;
  written_at?: string;
};

export type OpenCandidate = {
  class: string;
  disposition: ResidueDisposition;
  failure_mode: string;
  headRefOid: string;
  line: number;
  mergedAt: string;
  path: string;
  previously_promoted_issue: null | number;
  prNumber: number;
  raw_key: string;
};

export const ageDays = (mergedAt: string, now: Date): number =>
  Math.floor((now.getTime() - Date.parse(mergedAt)) / DAY_MS);

// A deferred finding is tracked work, due once its pull request merges; an
// accepted residual waits AGE_THRESHOLD_DAYS first.
export const isDue = (candidate: OpenCandidate, now: Date): boolean =>
  candidate.disposition === 'defer' ||
  ageDays(candidate.mergedAt, now) >= AGE_THRESHOLD_DAYS;

// Oldest merge first, then pull request, line and path: a total order over
// the cursor's own identity.
const byMergeOrder = (a: OpenCandidate, b: OpenCandidate): number => {
  const byMergedAt = Date.parse(a.mergedAt) - Date.parse(b.mergedAt);

  if (byMergedAt !== 0) return byMergedAt;

  if (a.prNumber !== b.prNumber) return a.prNumber - b.prNumber;

  if (a.line !== b.line) return a.line - b.line;

  if (a.path === b.path) return 0;

  return a.path < b.path ? -1 : 1;
};

// Step 6: total, stable order; skip past the cursor; slice to the cap.
// Due candidates come first, so a batch holds every due one it can before any
// newer one; within each group, merge order.
export const orderCandidates = (
  open: readonly OpenCandidate[],
  now: Date
): OpenCandidate[] =>
  open.toSorted(
    (a, b) =>
      Number(isDue(b, now)) - Number(isDue(a, now)) || byMergeOrder(a, b)
  );

// The cursor skips only within its own due group. A candidate that came due,
// or a deferred one merged since, sorts ahead of a cursor left on one not yet
// due without having been offered there, so it stays. Within the due group, a
// candidate ahead of the cursor that was not yet due when the cursor was
// written came due by age since, unoffered, so it stays too; a cursor written
// before it recorded its time cannot tell, and skips it until the sweep clears
// the cursor at its end. A held candidate is kept out of the rest of its run
// by `excludeTokens`, not by the cursor.
export const pastCursor = (
  ordered: readonly OpenCandidate[],
  cursor: CandidateCursor,
  now: Date
): readonly OpenCandidate[] => {
  if (cursor === null) return ordered;

  const cursorIndex = ordered.findIndex(
    (candidate) =>
      candidate.prNumber === cursor.pr_number &&
      candidate.path === cursor.path &&
      candidate.line === cursor.line
  );
  const atCursor = ordered[cursorIndex];

  if (atCursor === undefined) return ordered;

  const isCursorDue = isDue(atCursor, now);
  const writtenAt =
    cursor.written_at === undefined ? undefined : new Date(cursor.written_at);
  const cameDueSinceWritten = (candidate: OpenCandidate): boolean =>
    writtenAt !== undefined &&
    !Number.isNaN(writtenAt.getTime()) &&
    !isDue(candidate, writtenAt);

  return ordered.filter(
    (candidate, index) =>
      index > cursorIndex ||
      isDue(candidate, now) !== isCursorDue ||
      (isCursorDue && cameDueSinceWritten(candidate))
  );
};

export const tokenOf = (candidate: OpenCandidate): string =>
  encodeToken({
    line: candidate.line,
    path: candidate.path,
    pr_number: candidate.prNumber,
  });

export const holdTokenOf = (candidate: OpenCandidate): string =>
  encodeHoldToken({
    disposition: candidate.disposition,
    pr_number: candidate.prNumber,
    raw_key: candidate.raw_key,
  });

// A cursor token still holds every row on its coordinate, as it did when the
// sweep saved those in its state file.
export const isHeld = (
  excluded: ReadonlySet<string>,
  candidate: OpenCandidate
): boolean =>
  excluded.has(holdTokenOf(candidate)) || excluded.has(tokenOf(candidate));
