import {expect, test, vi} from 'vitest';
import {fakeEffects, ok} from '../audit/__tests__/fake-effects.js';
import {
  currentWindows,
  estimateWindows,
  followWindows,
  parseWindows,
  usageHold,
} from './usage.js';

const NOW = 1_797_640_000;
const FIVE_HOUR_RESET = 1_797_650_000;
const FIVE_HOUR = `five_hour\t40\t${FIVE_HOUR_RESET}\tlive\t15:20`;
const SEVEN_DAY = 'seven_day\t37\t1797900000\tlive\tWed 08:00';
const READING = parseWindows(`${FIVE_HOUR}\n${SEVEN_DAY}`);
const atStart = followWindows({}, {now: NOW, reading: READING, spentUsd: 0});

test('money spent since the last reading is added to it', () => {
  // $59 is 50 points of the five-hour window at $1.18 each.
  expect(estimateWindows(atStart, 59)).toMatchObject([
    {percent: 90},
    {percent: 42},
  ]);
});

test.each([
  ['below both', 10, undefined],
  ['the five-hour window waits for its reset', 59, 'five_hour'],
] as const)('%s', (_name, spentUsd, held) => {
  expect(usageHold(estimateWindows(atStart, spentUsd))?.name).toBe(held);
});

test.each([
  ['five_hour', 89, undefined],
  ['five_hour', 90, 'five_hour'],
  ['seven_day', 98, undefined],
  ['seven_day', 99, 'seven_day'],
])('%s at %i percent holds %s', (name, percent, held) => {
  expect(
    usageHold([{name, percent, resetsAt: FIVE_HOUR_RESET, resetsText: ''}])
      ?.name
  ).toBe(held);
});

test('a window that resets starts from nothing and counts what is spent after', () => {
  const reset = followWindows(atStart, {
    now: FIVE_HOUR_RESET,
    reading: READING,
    spentUsd: 59,
  });

  expect(estimateWindows(reset, 59)[0]?.percent).toBe(0);

  const later = followWindows(reset, {
    now: FIVE_HOUR_RESET + 3600,
    reading: READING,
    spentUsd: 177,
  });

  // $118 is the whole next window.
  expect(usageHold(estimateWindows(later, 177))).toMatchObject({
    name: 'five_hour',
    percent: 100,
    resetsAt: FIVE_HOUR_RESET + 5 * 3600,
  });
});

test('a new label on one window does not forget what the other has used', () => {
  const relabeled = followWindows(atStart, {
    now: FIVE_HOUR_RESET + 1,
    reading: parseWindows(
      `${FIVE_HOUR.replace('live', 'reset')}\n${SEVEN_DAY.replace('Wed ', '')}`
    ),
    spentUsd: 700,
  });

  expect(usageHold(estimateWindows(relabeled, 700))).toMatchObject({
    name: 'seven_day',
    percent: 99,
  });
});

test('a run with no usage reading says once that it holds only when it has one', () => {
  const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const context = {
    effects: fakeEffects({onRun: () => ok('')}),
    repoRoot: '/repo',
    runFolder: '/run',
  };

  currentWindows(context, 0);
  currentWindows(context, 1);

  expect(written).toHaveBeenCalledTimes(1);
  expect(written).toHaveBeenCalledWith(
    expect.stringContaining('holds at the plan windows only once')
  );
  written.mockRestore();
});

test('a newer reading replaces the estimate', () => {
  const read = followWindows(atStart, {
    now: NOW + 60,
    reading: parseWindows(FIVE_HOUR.replace('40', '55')),
    spentUsd: 59,
  });

  expect(estimateWindows(read, 59)).toMatchObject([
    {percent: 55},
    {percent: 42},
  ]);
});
