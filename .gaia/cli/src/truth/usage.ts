/**
 * How much of the plan's usage windows the run has used. A headless call does
 * not refresh the recorded reading, so the money spent since that reading is
 * converted to points and added.
 */

export type UsageWindow = {
  name: string;
  percent: number;
  resetsAt: number;
  resetsText: string;
};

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
