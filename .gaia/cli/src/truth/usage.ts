/**
 * How much of the plan's usage windows the run has used. A headless call
 * loads only user settings, so not the usage mod, and writes no reading, so the
 * money spent since this session's reading is converted to points and added.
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

export type WindowReset = Pick<UsageWindow, 'resetsAt' | 'resetsText'>;

/** A window as the run follows it between readings. */
type FollowedWindow = UsageWindow & {
  /** A call was refused on it, so before it resets only a reading of another live window or account replaces it. */
  isRefused?: boolean;
  /** The reading it was taken from; another one replaces it. */
  read: Pick<UsageWindow, 'percent' | 'resetsAt'>;
  /** What the run had spent when the window stood at `percent`. */
  spentUsd: number;
};

type FollowedWindows = Readonly<Record<string, FollowedWindow>>;

// Dollars per point, from readings paired with transcript prices over
// 2026-12-10 to 2026-12-19. The week takes the lower of its two measured
// rates, so the estimate errs high.
const WINDOWS: Readonly<
  Record<
    string,
    {
      /** The run holds at this share. */
      holdPercent: number;
      seconds: number;
      usdPerPoint: number;
    }
  >
> = {
  five_hour: {holdPercent: 90, seconds: 5 * 3600, usdPerPoint: 1.18},
  seven_day: {holdPercent: 99, seconds: 7 * 24 * 3600, usdPerPoint: 11.24},
};

// The drift `GAIA_RATE_LIMITS_SAME_WINDOW_SECONDS` in `.gaia/scripts/rate-limits-lib.sh`
// allows one window's reset, and the two minutes `fiveHourReset` can add.
const SAME_RESET_SECONDS = 600 + 120;

const isSameReset = (one: number, other: number): boolean =>
  Math.abs(one - other) <= SAME_RESET_SECONDS;

/** Reads `rate-limits.sh windows`; a line it cannot read is left out. */
export const parseWindows = (text: string): UsageWindow[] =>
  text.split('\n').flatMap((line) => {
    const [name, percent, resetsAt, , resetsText] = line.split('\t');

    return (
        name !== undefined &&
          Object.hasOwn(WINDOWS, name) &&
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

const windowsFile = (runFolder: string): string =>
  path.join(runFolder, 'usage.json');

const readFollowed = (
  effects: Effects,
  runFolder: string
): FollowedWindows | undefined =>
  readJson(effects, windowsFile(runFolder)) as FollowedWindows | undefined;

/**
 * Starts a run's usage count where the one before it stands. The tool's own
 * calls do not move the recorded reading, so a fresh count would forget what
 * the earlier run spent.
 */
export const carryWindows = (
  effects: Effects,
  {from, spentUsd, to}: {from: string; spentUsd: number; to: string}
): void => {
  const followed = readFollowed(effects, from);

  if (followed === undefined || readFollowed(effects, to) !== undefined) return;

  writeJson(
    effects,
    windowsFile(to),
    Object.fromEntries(
      Object.entries(followed).map(([name, window]) => [
        name,
        {...window, spentUsd: window.spentUsd - spentUsd},
      ])
    )
  );
};

// A live window's reset holds still on one account. An early reset of the same
// account's window reads the same: forgetting a refused window then costs one
// more refused call.
const isAnotherAccount = (
  followed: FollowedWindows,
  reading: readonly UsageWindow[],
  now: number
): boolean =>
  reading.some(({name, resetsAt}) => {
    const read = followed[name]?.read;

    return (
      read !== undefined &&
      now < read.resetsAt &&
      now < resetsAt &&
      !isSameReset(resetsAt, read.resetsAt)
    );
  });

/**
 * Each window from its newest reading on, except that until it resets a refused
 * one takes only a reading of another live window. One that resets while the
 * reading stands still starts again from nothing, so spending after it still
 * counts. One the reading leaves out ends at its reset: a session's first
 * reading can be partial, and an account can lack a window. The week ends
 * sooner, at the first reading of a new five-hour window that leaves it out:
 * once the old five hours have reset, another account's looks the same, and a
 * week is long to hold for a window this account may lack. If this one has it
 * after all, its next reading brings it back, or for the five hours a refused
 * call. With no reading at all it starts again. A reading from another account
 * replaces every window.
 */
export const followWindows = (
  earlier: FollowedWindows,
  {
    now,
    reading,
    spentUsd,
  }: {
    /** Epoch seconds. */
    now: number;
    reading: readonly UsageWindow[];
    spentUsd: number;
  }
): FollowedWindows => {
  const followed = isAnotherAccount(earlier, reading, now) ? {} : earlier;

  const isNew = ({name, percent, resetsAt}: UsageWindow): boolean => {
    const held = followed[name];

    // A reading of the same window, taken before the refused call ended, can
    // still show less, and one of an expired window says nothing about this
    // one.
    if (
      held?.isRefused &&
      now < held.resetsAt &&
      (resetsAt <= now || isSameReset(resetsAt, held.resetsAt))
    ) {
      return false;
    }

    return held?.read.percent !== percent || held.read.resetsAt !== resetsAt;
  };
  const lastFiveHourReset = followed.five_hour?.read.resetsAt ?? 0;
  const isNewFiveHours = reading.some(
    ({name, resetsAt}) =>
      name === 'five_hour' &&
      now < resetsAt &&
      !isSameReset(resetsAt, lastFiveHourReset)
  );
  const taken = {
    ...followed,
    ...Object.fromEntries(
      reading
        .filter((window) => isNew(window))
        .map((window) => [
          window.name,
          {
            ...window,
            read: {percent: window.percent, resetsAt: window.resetsAt},
            spentUsd,
          },
        ])
    ),
  };

  return Object.fromEntries(
    Object.entries(taken).flatMap(([name, window]) => {
      const isLeftOut =
        reading.length > 0 && !reading.some((read) => read.name === name);

      if (
        isLeftOut &&
        (now >= window.resetsAt || (name === 'seven_day' && isNewFiveHours))
      ) {
        return [];
      }

      if (now < window.resetsAt) return [[name, window]];

      const resetsAt = now + (WINDOWS[name]?.seconds ?? 0);

      return [
        [
          name,
          {
            ...window,
            isRefused: false,
            percent: 0,
            resetsAt,
            resetsText: new Date(resetsAt * 1000).toString().slice(0, 21),
            spentUsd,
          },
        ],
      ];
    })
  );
};

/** Each window's use now, with the money spent since it was taken added. */
export const estimateWindows = (
  followed: FollowedWindows,
  spentUsd: number
): UsageWindow[] =>
  Object.values(followed).map(({name, resetsAt, resetsText, ...window}) => ({
    name,
    percent: Math.min(
      100,
      Math.round(
        window.percent +
          (spentUsd - window.spentUsd) / (WINDOWS[name]?.usdPerPoint ?? 1)
      )
    ),
    resetsAt,
    resetsText,
  }));

/** Follows the windows on disk, so every stage and every resume counts on from the last. */
export const currentWindows = (
  {
    effects,
    repoRoot,
    runFolder,
  }: {effects: Effects; repoRoot: string; runFolder: string},
  spentUsd: number
): UsageWindow[] => {
  const text = effects.run(
    'bash',
    [path.join(repoRoot, '.gaia/scripts/rate-limits.sh'), 'windows'],
    {cwd: repoRoot}
  ).stdout;
  const held = readFollowed(effects, runFolder);
  const followed = followWindows(held ?? {}, {
    now: effects.now().getTime() / 1000,
    reading: parseWindows(text),
    spentUsd,
  });

  // The file written below keeps this to once a run.
  if (held === undefined && Object.keys(followed).length === 0) {
    process.stderr.write(
      'truth: this session has no usage reading yet; the run holds at the plan windows only once it has one\n'
    );
  }

  writeJson(effects, windowsFile(runFolder), followed);

  return estimateWindows(followed, spentUsd);
};

const minutesOfDay = (now: Date, timeZone: string): number | undefined => {
  try {
    const [hour, minute] = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      hourCycle: 'h23',
      minute: '2-digit',
      timeZone,
    })
      .format(now)
      .split(':');

    return Number(hour) * 60 + Number(minute);
  } catch {
    // A time zone this Node does not know.
    return undefined;
  }
};

/**
 * The reset a refused call names, as in `You've hit your 5-hour limit · resets
 * 11:20am (Asia/Tokyo)`. Nothing for another limit, or with no time still to come
 * that it can read.
 */
export const fiveHourReset = (
  text: string,
  now: Date
): undefined | WindowReset => {
  const named =
    /5-hour limit.*resets (?<at>(?<hour>\d{1,2})(?::(?<minute>\d{2}))?(?<half>[ap])m \((?<zone>[^)]+)\))/i.exec(
      text
    )?.groups;

  if (named === undefined) return undefined;

  const {at = '', half, hour, minute = '0', zone = ''} = named;
  const from = minutesOfDay(now, zone);

  if (from === undefined) return undefined;

  const until =
    ((Number(hour) % 12) + (half?.toLowerCase() === 'p' ? 12 : 0)) * 60 +
    Number(minute);
  // The text gives no seconds, so the run waits out the minute it names.
  const minutes = ((until - from + 24 * 60) % (24 * 60)) + 1;

  // Further off than a whole window, the time named has passed.
  return minutes > 5 * 60 ?
      undefined
    : {resetsAt: now.getTime() / 1000 + minutes * 60, resetsText: at};
};

/** Counts the five-hour window as used up until `reset`, so the run holds until then. */
export const fillFiveHourWindow = (
  {effects, runFolder}: {effects: Effects; runFolder: string},
  reset: WindowReset
): void => {
  const followed = readFollowed(effects, runFolder);
  const full = {isRefused: true, name: 'five_hour', percent: 100, ...reset};

  writeJson(effects, windowsFile(runFolder), {
    ...followed,
    five_hour: {read: full, spentUsd: 0, ...followed?.five_hour, ...full},
  });
};

/** The window that holds the run, the week before the five hours. */
export const usageHold = (
  windows: readonly UsageWindow[]
): undefined | UsageWindow =>
  windows
    .filter(({name, percent}) => percent >= (WINDOWS[name]?.holdPercent ?? 100))
    .toSorted((a, b) => b.name.localeCompare(a.name))[0];
