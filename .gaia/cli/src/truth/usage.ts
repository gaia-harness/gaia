/**
 * How much of the plan's usage windows the run has used. A headless call does
 * not refresh the recorded reading, so the money spent since that reading is
 * converted to points and added.
 */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {readJson, writeJson} from './run-store.js';

export type UsageWindow = {
  name: string;
  percent: number;
  resetsAt: number;
  resetsText: string;
};

type UsageBaseline = {spentUsd: number; text: string};

/** The run holds at this share of either window. */
const HOLD_PERCENT = 90;

// Dollars per point, from readings paired with transcript prices over
// 2026-12-10 to 2026-12-19. The week takes the dearer of its two measured
// rates' inverse, so the estimate errs high.
const USD_PER_POINT: Readonly<Record<string, number>> = {
  five_hour: 1.18,
  seven_day: 11.24,
};

/** Reads `rate-limits.sh windows`; a line it cannot read is left out. */
export const parseWindows = (text: string): UsageWindow[] =>
  text.split('\n').flatMap((line) => {
    const [name, percent, resetsAt, , resetsText] = line.split('\t');

    return (
        name !== undefined &&
          Object.hasOwn(USD_PER_POINT, name) &&
          percent !== undefined &&
          resetsAt !== undefined
      ) ?
        [
          {
            name,
            percent: Number(percent),
            resetsAt: Number(resetsAt),
            resetsText: resetsText ?? '',
          },
        ]
      : [];
  });

const baselineFile = (runFolder: string): string =>
  path.join(runFolder, 'usage.json');

/**
 * Starts a run's usage count where the one before it stands. The recorded
 * reading does not move while the tool runs, so a fresh count would forget
 * what the earlier run spent.
 */
export const carryBaseline = (
  effects: Effects,
  {from, spentUsd, to}: {from: string; spentUsd: number; to: string}
): void => {
  const held = readJson(effects, baselineFile(from)) as
    undefined | UsageBaseline;

  if (held === undefined || effects.readFile(baselineFile(to)) !== undefined) {
    return;
  }

  writeJson(effects, baselineFile(to), {
    ...held,
    spentUsd: held.spentUsd - spentUsd,
  });
};

/**
 * The reading as this run first saw it, so spend since then can be added to
 * it. Kept on disk: every stage and every resume counts from the same point.
 */
export const usageBaseline = (
  {
    effects,
    repoRoot,
    runFolder,
  }: {effects: Effects; repoRoot: string; runFolder: string},
  spentUsd: number
): UsageBaseline => {
  const text = effects.run(
    'bash',
    [path.join(repoRoot, '.gaia/scripts/rate-limits.sh'), 'windows'],
    {cwd: repoRoot}
  ).stdout;

  const file = baselineFile(runFolder);
  const held = readJson(effects, file) as undefined | UsageBaseline;

  if (held?.text === text) return held;

  const reading = {spentUsd, text};

  writeJson(effects, file, reading);

  return reading;
};

/** Each window as it stands now, `now` in epoch seconds. */
export const estimateWindows = ({
  now,
  reading,
  spentSinceUsd,
}: {
  now: number;
  reading: readonly UsageWindow[];
  spentSinceUsd: number;
}): UsageWindow[] =>
  reading.map((window) => ({
    ...window,
    percent:
      now >= window.resetsAt ?
        0
      : Math.round(
          window.percent + spentSinceUsd / (USD_PER_POINT[window.name] ?? 1)
        ),
  }));

/** The window that holds the run, the week before the five hours. */
export const usageHold = (
  windows: readonly UsageWindow[]
): undefined | UsageWindow =>
  windows
    .filter(({percent}) => percent >= HOLD_PERCENT)
    .toSorted((a, b) => b.name.localeCompare(a.name))[0];
