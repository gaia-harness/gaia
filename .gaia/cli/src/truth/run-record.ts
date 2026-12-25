/** Where a run keeps its files, and the two records the start writes. */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import type {LedgerRow} from './ledger.js';
import {readJson, writeJson} from './run-store.js';
import type {Chunk, Claim} from './types.js';

export type RunRecord = {
  capUsd: number;
  /** The commit every claim is judged at. */
  commit: string;
  /** The commit falses are confirmed at. A sweep sets it when confirming starts, a check at once. */
  confirmCommit?: string;
  /** Where finding stops. */
  findingUsd: number;
  id: string;
  /** Nothing is read for wording. */
  isClaimsOnly?: boolean;
  /** Calibration extracts from some files only to count what it finds. */
  isJudgingExtracted: boolean;
  /**
   * What the second look clears is asked once more. Calibration cases kept
   * from before the tool did this lack it, and are not asked the repeat.
   */
  isLookingTwice?: boolean;
  /** `check`: one branch, for its claims alone. */
  mode: 'calibration' | 'changes' | 'check' | 'full';
  seed: number;
  /** Where re-judging and confirming stop. */
  settlingUsd: number;
  /** When a calibration case was made; cases made before the tool recorded it lack it. */
  startedAt?: string;
};

/** What the start found to do. */
export type StartPlan = {
  extract: Chunk[];
  /** Ledger rows that stand without being judged again. */
  kept: LedgerRow[];
  /** Ledger claims to judge again, or calibration's known ones. */
  recheck: Claim[];
  /** The rechecked ids drawn from claims the trigger would have skipped. */
  sampled: string[];
  wording: Chunk[];
};

export const judgedTree = (runFolder: string): string =>
  path.join(runFolder, 'tree');

/** Where falses are confirmed: a tree of its own once main has moved on. */
export const confirmTree = (
  runFolder: string,
  {commit, confirmCommit = commit}: RunRecord
): string =>
  confirmCommit === commit ?
    judgedTree(runFolder)
  : path.join(runFolder, 'confirm-tree');

const readRecord = <Row>(
  effects: Effects,
  runFolder: string,
  name: string
): Row => {
  const row = readJson(effects, path.join(runFolder, name));

  if (row === undefined) throw new Error(`cannot read ${runFolder}/${name}`);

  return row as Row;
};

export const readRun = (effects: Effects, runFolder: string): RunRecord =>
  readRecord(effects, runFolder, 'run.json');

export const writeRun = (
  effects: Effects,
  runFolder: string,
  record: RunRecord
): void => {
  writeJson(effects, path.join(runFolder, 'run.json'), record);
};

export const readStart = (effects: Effects, runFolder: string): StartPlan =>
  readRecord(effects, runFolder, 'start.json');

export const writeStart = (
  effects: Effects,
  runFolder: string,
  plan: StartPlan
): void => {
  writeJson(effects, path.join(runFolder, 'start.json'), plan);
};
