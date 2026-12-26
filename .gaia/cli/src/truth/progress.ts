/** Where a list of batches stands, what stops it, and its waits for a usage window. */
import type {Effects} from '../audit/effects.js';
import {cents} from './budget.js';
import {readSpend} from './run-store.js';
import {currentWindows, usageHold} from './usage.js';

export type Progress = {
  failedInARow: number;
  missing: string[];
  /** Called when a call ends and gives back what it had reserved. */
  releases: Set<() => void>;
  reservedUsd: number;
  stop?: Stop;
  /** Ends each wait for a usage window. */
  waits: Set<() => void>;
};

export type Stop = {
  detail: string;
  reason: 'budget' | 'failures' | 'projection' | 'signal' | 'tree' | 'usage';
};

export const refusedStop = (batchId: string): Stop => ({
  detail: `the model refused ${batchId} on a usage limit; run the same command after it resets`,
  reason: 'usage',
});

/** The first stop counts, and ends every wait for a usage window. A wait for money ends with a call in flight. */
export const stopRun = (progress: Progress, stop: Stop): void => {
  progress.stop ??= stop;

  for (const endWait of progress.waits) endWait();
};

// Three batches in a row failing both attempts is a broken setup, not bad luck.
const MOST_FAILED_IN_A_ROW = 3;

export const countFailure = (progress: Progress, batchId: string): void => {
  progress.failedInARow += 1;

  if (progress.failedInARow >= MOST_FAILED_IN_A_ROW) {
    stopRun(progress, {
      detail: `${MOST_FAILED_IN_A_ROW} batches in a row failed twice, last ${batchId}`,
      reason: 'failures',
    });
  }
};

/** Gives back what an ended call had reserved. */
export const releaseMoney = (progress: Progress, usd: number): void => {
  // To the cent: a float left over would read as a call still in flight.
  progress.reservedUsd = cents(progress.reservedUsd - usd);

  for (const release of progress.releases) release();

  progress.releases.clear();
};

/** Ends when a call in flight gives its money back. */
export const nextRelease = async ({releases}: Progress): Promise<void> =>
  new Promise((resolve) => {
    releases.add(resolve);
  });

const waitUntil = async (
  effects: Effects,
  {waits}: Progress,
  seconds: number
): Promise<void> =>
  new Promise((resolve) => {
    const timer = {cancel: (): void => {}};

    const endWait = (): void => {
      timer.cancel();
      waits.delete(endWait);
      resolve();
    };

    waits.add(endWait);
    timer.cancel = effects.setTimer(
      Math.max(0, seconds * 1000 - effects.now().getTime()),
      endWait
    );
  });

/** Holds through a five-hour reset; a full week stops the run instead. */
export const holdForUsage = async (
  context: {effects: Effects; repoRoot: string; runFolder: string},
  progress: Progress
): Promise<Stop | undefined> => {
  const {effects, runFolder} = context;
  const held = usageHold(
    currentWindows(context, readSpend(effects, runFolder).totalUsd)
  );

  if (held === undefined || progress.stop !== undefined) return undefined;

  if (held.name === 'seven_day') {
    return {
      detail: `the weekly usage window is at ${held.percent}%; run the same command after ${held.resetsText}`,
      reason: 'usage',
    };
  }

  process.stderr.write(
    `truth: the five-hour usage window is at ${held.percent}%; waiting until ${held.resetsText}\n`
  );
  await waitUntil(effects, progress, held.resetsAt);

  return holdForUsage(context, progress);
};
