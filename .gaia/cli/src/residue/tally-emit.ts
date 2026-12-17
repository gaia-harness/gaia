/**
 * Output shapes and builders of `gaia residue-tally`: the emitted JSON, its
 * cursor and the failure arm. See `tally.ts`.
 */
import type {ResidueCursor} from './cache.js';
import type {EmittedCandidate, EmittedMalformed} from './compute-candidates.js';
import type {StoreSkip} from './store.js';
import {encodeToken} from './token.js';

export type EmitCursor = null | {
  line: number;
  path: string;
  pr_number: number;
  token: string;
  written_at?: string;
};

export const cursorForEmit = (cursor: null | ResidueCursor): EmitCursor =>
  cursor === null ? null : {...cursor, token: encodeToken(cursor)};

export type TallyEmit = {
  aged_candidate_count: number;
  candidate_count: number;
  candidates: EmittedCandidate[];
  cap: number;
  count_approximate: boolean;
  cursor: EmitCursor;
  gh_ok: boolean;
  malformed: EmittedMalformed[];
  remaining_count: number;
  schema: 'v1';
  store_skipped: StoreSkip[];
  total_keyed_count: number;
  unheld_aged_count: number;
  window: WindowEmit;
};

export type WindowEmit = {
  high_water_merged_at: null | string;
  mode: 'full' | 'incremental';
  truncated: boolean;
};

export const printEmit = (emit: TallyEmit): void => {
  process.stdout.write(`${JSON.stringify(emit)}\n`);
};

// The shared shape of the two `gh_ok: false` arms: a failed window read (no
// corpus at all) and a failed issue read (attribution succeeded, but nothing
// can be safely suppressed). Callers vary only `total_keyed_count`.
export const buildFailureEmit = (params: {
  cap: number;
  countOnly: boolean;
  cursor: EmitCursor;
  storeSkipped: StoreSkip[];
  totalKeyedCount: number;
  window: WindowEmit;
}): TallyEmit => ({
  aged_candidate_count: 0,
  candidate_count: 0,
  candidates: [],
  cap: params.cap,
  count_approximate: params.countOnly,
  cursor: params.cursor,
  gh_ok: false,
  malformed: [],
  remaining_count: 0,
  schema: 'v1',
  store_skipped: params.storeSkipped,
  total_keyed_count: params.totalKeyedCount,
  unheld_aged_count: 0,
  window: params.window,
});
