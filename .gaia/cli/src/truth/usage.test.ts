import {expect, test} from 'vitest';
import {estimateWindows, parseWindows, usageHold} from './usage.js';

const READING = [
  'five_hour\t40\t1797650000\tlive\t15:20',
  'seven_day\t37\t1797900000\tlive\tWed 08:00',
].join('\n');

test('money spent since the last reading is added to it', () => {
  const windows = parseWindows(READING);

  // $59 is 50 points of the five-hour window at $1.18 each.
  expect(
    estimateWindows({now: 1_797_640_000, reading: windows, spentSinceUsd: 59})
  ).toMatchObject([{percent: 90}, {percent: 42}]);
});

test.each([
  ['below both', 10, undefined],
  ['the five-hour window waits for its reset', 59, 'five_hour'],
] as const)('%s', (_name, spentSinceUsd, held) => {
  const windows = estimateWindows({
    now: 1_797_640_000,
    reading: parseWindows(READING),
    spentSinceUsd,
  });

  expect(usageHold(windows)?.name).toBe(held);
});

test('a window past its reset starts from nothing', () => {
  expect(
    estimateWindows({
      now: 1_797_650_001,
      reading: parseWindows(READING),
      spentSinceUsd: 0,
    })[0]
  ).toMatchObject({percent: 0});
});
