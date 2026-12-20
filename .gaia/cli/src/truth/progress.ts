/** Where a list of batches stands, what stops it, and its waits for a usage window. */
import type {Effects} from '../audit/effects.js';
import {readSpend} from './run-store.js';
import {currentWindows, usageHold} from './usage.js';

export type Progress = {
  failedInARow: number;
  missing: string[];
  reservedUsd: number;
  stop?: Stop;
  /** Ends each wait in progress. */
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

/** The first stop counts, and no wait outlasts it. */
export const stopRun = (progress: Progress, stop: Stop): void => {
  progress.stop ??= stop;

  for (const endWait of progress.waits) endWait();
};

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
