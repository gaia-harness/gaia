import {expect, test, vi} from 'vitest';
import {fakeEffects, ok} from '../audit/__tests__/fake-effects.js';
import {
  currentWindows,
  estimateWindows,
  fillFiveHourWindow,
  fiveHourReset,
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
  expect(estimateWindows(atStart, 590)[0]?.percent).toBe(100);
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

// 11:20 in Tokyo is 02:20 UTC.
const LIMIT_TEXT = "You've hit your 5-hour limit · resets 11:20am (Asia/Tokyo)";

test.each([
  ['later that day', LIMIT_TEXT, '2026-12-20T00:00:30Z', 141],
  ['in the minute it names', LIMIT_TEXT, '2026-12-20T02:20:10Z', 1],
  [
    'on the hour, past midnight',
    LIMIT_TEXT.replace('11:20am', '12am'),
    '2026-12-20T14:00:00Z',
    61,
  ],
])('a refusal read %s', (_name, text, at, minutes) => {
  const now = new Date(at);

  expect(fiveHourReset(text, now)?.resetsAt).toBe(
    now.getTime() / 1000 + minutes * 60
  );
});

test.each([
  ['another limit', LIMIT_TEXT.replace('5-hour', 'weekly')],
  ['an unknown time zone', LIMIT_TEXT.replace('Asia/Tokyo', 'Nowhere/None')],
  ['a time already past', LIMIT_TEXT.replace('11:20am', '8:59am')],
  ['no time', "You've hit your 5-hour limit"],
])('a refusal naming %s gives no reset', (_name, text) => {
  expect(fiveHourReset(text, new Date('2026-12-20T00:00:00Z'))).toBeUndefined();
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

/** A run refused a call on its five-hour window while the reading showed 70%; `show` sets the next reading of both windows, `showOnlyWeek` one without the five hours. */
const refusedWorld = () => {
  let text = '';
  const effects = fakeEffects({onRun: () => ok(text)});
  const context = {effects, repoRoot: '/repo', runFolder: '/run'};
  const now = effects.now().getTime() / 1000;

  const show = (fiveHour: string, sevenDay: string) => {
    text = `five_hour\t${fiveHour}\tlive\t\nseven_day\t${sevenDay}\tlive\t`;
  };

  const showOnlyWeek = (sevenDay: string) => {
    text = `seven_day\t${sevenDay}\tlive\t`;
  };

  show(`70\t${now + 1740}`, `99\t${now + 200_000}`);
  currentWindows(context, 0);
  fillFiveHourWindow(context, {resetsAt: now + 1800, resetsText: '9:30am'});

  return {context, now, show, showOnlyWeek};
};

test.each([
  ['its own reading changes', 1740],
  ['its own reading moves its reset by 10 minutes', 1140],
  ['a reading of an expired window appears', -3600],
])('a refused window stays full until its reset when %s', (_name, seconds) => {
  const {context, now, show} = refusedWorld();

  show(`82\t${now + seconds}`, `50\t${now + 200_000}`);

  expect(usageHold(currentWindows(context, 0))).toMatchObject({
    name: 'five_hour',
    resetsAt: now + 1800,
  });
});

test("another account's reading replaces a full week and a refused five-hour window at once", () => {
  const {context, now, show} = refusedWorld();

  show(`3\t${now + 9000}`, `5\t${now + 500_000}`);

  const windows = currentWindows(context, 0);

  expect(windows).toMatchObject([{percent: 3}, {percent: 5}]);
  expect(usageHold(windows)).toBeUndefined();
});

test("another account's five-hour window that resets beside the refused one replaces it", () => {
  const {context, now, show} = refusedWorld();

  show(`3\t${now + 1500}`, `5\t${now + 500_000}`);

  expect(currentWindows(context, 0)).toMatchObject([
    {percent: 3, resetsAt: now + 1500},
    {percent: 5},
  ]);
});

test('a window another account does not have is forgotten, a refused one too', () => {
  const {context, now, showOnlyWeek} = refusedWorld();

  showOnlyWeek(`5\t${now + 500_000}`);

  expect(currentWindows(context, 0).map(({name}) => name)).toStrictEqual([
    'seven_day',
  ]);
});

test.each([
  ['the reading leaves out', parseWindows(SEVEN_DAY), ['seven_day']],
  ['no reading says anything about', [], ['five_hour', 'seven_day']],
])(
  'a window %s is followed to its reset, then held only without a reading',
  (_name, reading, after) => {
    const live = followWindows(atStart, {now: NOW + 60, reading, spentUsd: 59});

    expect(usageHold(estimateWindows(live, 59))?.name).toBe('five_hour');
    expect(
      Object.keys(
        followWindows(live, {now: FIVE_HOUR_RESET, reading, spentUsd: 59})
      )
    ).toStrictEqual(after);
  }
);

test('a full week ends once a reading of a new five-hour window leaves it out', () => {
  const full = followWindows(
    {},
    {
      now: NOW,
      reading: parseWindows(`${FIVE_HOUR}\n${SEVEN_DAY.replace('37', '99')}`),
      spentUsd: 0,
    }
  );
  const isWeekHeld = (now: number, fiveHour: string): boolean =>
    'seven_day' in
    followWindows(full, {now, reading: parseWindows(fiveHour), spentUsd: 0});

  expect(isWeekHeld(NOW + 60, FIVE_HOUR.replace('40', '55'))).toBe(true);
  expect(isWeekHeld(FIVE_HOUR_RESET + 3600, FIVE_HOUR)).toBe(true);
  expect(
    isWeekHeld(
      FIVE_HOUR_RESET + 3600,
      `five_hour\t3\t${FIVE_HOUR_RESET + 5 * 3600}\tlive\t`
    )
  ).toBe(false);
});

test('a lower reading replaces a full window no call was refused on', () => {
  const full = followWindows(
    {},
    {
      now: NOW,
      reading: parseWindows(SEVEN_DAY.replace('37', '100')),
      spentUsd: 0,
    }
  );
  const lower = followWindows(full, {
    now: NOW + 60,
    reading: parseWindows(SEVEN_DAY.replace('37', '5')),
    spentUsd: 0,
  });

  expect(usageHold(estimateWindows(full, 0))?.name).toBe('seven_day');
  expect(usageHold(estimateWindows(lower, 0))).toBeUndefined();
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
