import {expect, test, vi} from 'vitest';
import {readSpend, recordEvent} from './run-store.js';
import {batch, ids, RUN, world} from './runner-fixture.js';
import {runBatches} from './runner.js';

test('a call the process died under is charged what it had reserved', async () => {
  let atSpawn = '';
  const first = world(() => {
    atSpawn = first.effects.files.get(`${RUN}/events.jsonl`) ?? '';

    return {rows: []};
  });

  await runBatches(first.context, [batch('j-0')]);

  // The events as a killed process leaves them: written before the call ended.
  const {context, effects} = world(() => ({rows: []}));

  effects.files.set(`${RUN}/events.jsonl`, atSpawn);
  await runBatches(context, []);
  await runBatches(context, []);

  const {reservedUsd} = JSON.parse(atSpawn) as {reservedUsd: number};

  expect(reservedUsd).toBeGreaterThan(0);

  const spend = readSpend(effects, RUN);

  expect(spend.totalUsd).toBe(reservedUsd);
  expect(spend.usdByStage).toStrictEqual({'judge-prose': reservedUsd});
  expect(spend.measuredByStage).toStrictEqual({});
});

test('a call past its time is stopped and charged all it had reserved', async () => {
  const {context, effects} = world(() => ({hangs: true}));
  const result = await runBatches(context, [batch('j-0')]);

  expect(effects.signals[0]).toStrictEqual({pid: 100, signal: 'SIGTERM'});
  expect(result.missing).toStrictEqual(['j-0']);
  expect(readSpend(effects, RUN).totalUsd).toBeGreaterThanOrEqual(3);
});

test('no call starts that could pass the limit, and the rest is left for a resume', async () => {
  const {attempts, context, effects} = world(() => ({cost: 2}));
  const result = await runBatches(
    {...context, limitUsd: 20},
    ids(20).map((id) => batch(id))
  );

  expect(result.stop?.reason).toBe('budget');
  expect(readSpend(effects, RUN).totalUsd).toBeLessThanOrEqual(20);

  const before = attempts.size;

  await runBatches(
    {...context, limitUsd: 30},
    ids(20).map((id) => batch(id))
  );

  expect(attempts.size).toBeGreaterThan(before);
  expect([...attempts.values()].every((count) => count === 1)).toBe(true);
});

test('a call waits for the money that calls in flight give back', async () => {
  const {attempts, context} = world(() => ({cost: 0.1}));
  const result = await runBatches(
    {...context, limitUsd: 4},
    ids(6).map((id) => batch(id))
  );

  expect(result.stop).toBeUndefined();
  expect(attempts.size).toBe(6);
});

test('a run at its limit stops once no call is left to give money back', async () => {
  // Reservations that rise in uneven cents, which floats do not add back to 0.
  const {attempts, context} = world(() => ({
    cost: (30 + attempts.size * 11) / 100,
  }));
  const result = await runBatches(
    {...context, isPastProjection: true, limitUsd: 10},
    ids(40).map((id) => batch(id))
  );

  expect(result.stop?.reason).toBe('budget');
});

test('calls that start together do not reserve the same money', async () => {
  const {attempts, context} = world(() => ({cost: 2}));
  const result = await runBatches(
    {...context, limitUsd: 4},
    ids(3).map((id) => batch(id))
  );

  expect(result.stop?.reason).toBe('budget');
  expect(attempts.size).toBe(1);
});

test('a measured projection past the limit stops the run, unless it is told to go on', async () => {
  const dear = world(() => ({cost: 0.5}));
  const result = await runBatches(
    dear.context,
    ids(30).map((id) => batch(id))
  );

  expect(result.stop?.reason).toBe('projection');
  expect(dear.attempts.size).toBeLessThan(15);

  // Running again without the flag does not get past it.
  const stoppedAt = dear.attempts.size;
  const again = await runBatches(
    dear.context,
    ids(30).map((id) => batch(id))
  );

  expect(again.stop?.reason).toBe('projection');
  expect(dear.attempts.size).toBe(stoppedAt);

  const allowed = world(() => ({cost: 0.5}));

  expect(
    await runBatches(
      {...allowed.context, isPastProjection: true},
      ids(30).map((id) => batch(id))
    )
  ).toStrictEqual({missing: [], stop: undefined});
});

test('money settling spent stops a resumed finding stage for `budget`, not for `projection`', async () => {
  const {context, effects} = world(() => ({}));

  recordEvent(effects, RUN, {
    batch: 'rejudge-prose-001',
    costUsd: 9.5,
    isOk: true,
    stage: 'rejudge-prose',
    units: 1,
  });

  const result = await runBatches({...context, limitUsd: 10}, [batch('j-0')]);

  expect(result.stop?.reason).toBe('budget');
});

test('a rate limit stops the run without spending the batch attempt', async () => {
  const {context} = world((id) =>
    id === 'j-1' ? {error: 'usage limit reached'} : {}
  );
  const result = await runBatches(
    context,
    ids(9).map((id) => batch(id))
  );

  expect(result.stop?.reason).toBe('usage');
  expect(result.missing).toStrictEqual([]);
});

const FIVE_HOUR_REFUSAL = {
  error: "You've hit your 5-hour limit · resets 9:10am (Asia/Tokyo)",
  isRefused: true,
};

test('a call refused on the five-hour limit waits for the reset and is asked again', async () => {
  const {attempts, context, effects} = world(
    (_id, attempt) => (attempt === 1 ? FIVE_HOUR_REFUSAL : {}),
    // The clock starts at 9:00 in Tokyo. The stored reading's later reset is not the one to wait for.
    {window: 'five_hour\t40\t1796533200\tlive\t14:00\n'}
  );
  const notice = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const running = runBatches(context, [batch('j-0')]);

  await vi.waitFor(() => {
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('9:10am'));
  });
  expect(attempts.get('j-0')).toBe(1);
  notice.mockRestore();

  effects.advance(11 * 60_000);

  expect(await running).toStrictEqual({missing: [], stop: undefined});
  expect(attempts.get('j-0')).toBe(2);
});

test('a call still refused after the reset stops the run instead of waiting again', async () => {
  const {attempts, context, effects} = world(() => FIVE_HOUR_REFUSAL);
  const notice = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const running = runBatches(context, [batch('j-0')]);

  await vi.waitFor(() => {
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('9:10am'));
  });
  effects.advance(11 * 60_000);

  const {stop} = await running;

  notice.mockRestore();
  expect(stop?.reason).toBe('usage');
  expect(attempts.get('j-0')).toBe(2);
});

test.each([
  [
    'the five-hour limit with no reset time named',
    {...FIVE_HOUR_REFUSAL, error: "You've hit your 5-hour limit"},
  ],
  [
    'the weekly limit',
    {
      ...FIVE_HOUR_REFUSAL,
      error: "You've hit your weekly limit · resets 9:10am (Asia/Tokyo)",
    },
  ],
])('a call refused on %s stops the run', async (_name, answer) => {
  const {attempts, context} = world(() => answer);
  const notice = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const {missing, stop} = await runBatches(context, [batch('j-0')]);

  notice.mockRestore();
  expect(stop?.reason).toBe('usage');
  expect(missing).toStrictEqual([]);
  expect(attempts.get('j-0')).toBe(1);
});

test('an overloaded API costs the batch an attempt and does not stop the run', async () => {
  const {attempts, context} = world((_id, attempt) =>
    attempt === 1 ? {error: 'overloaded_error'} : {}
  );

  expect(await runBatches(context, [batch('j-0')])).toStrictEqual({
    missing: [],
    stop: undefined,
  });
  expect(attempts.get('j-0')).toBe(2);
});

test('a weekly window at 99% stops the run before the next call', async () => {
  const {attempts, context} = world(() => ({}), {
    window: 'seven_day\t99\t1797900000\tlive\tWed 08:00\n',
  });
  const result = await runBatches(context, [batch('j-0')]);

  expect(result.stop?.reason).toBe('usage');
  expect(attempts.size).toBe(0);
});

test('money spent in an earlier stage still counts toward the usage window', async () => {
  const {attempts, context} = world(() => ({cost: 60}), {
    window: 'seven_day\t95\t1797900000\tlive\tWed 08:00\n',
  });
  const dearRun = {...context, limitUsd: 1000};

  await runBatches(dearRun, [batch('j-0')]);

  const result = await runBatches(dearRun, [batch('w-0')]);

  expect(result.stop?.reason).toBe('usage');
  expect(attempts.has('w-0')).toBe(false);
});

test('the five-hour window at 90% waits for its reset and goes on', async () => {
  const {attempts, context, effects} = world(() => ({}), {
    window: 'five_hour\t95\t1796515300\tlive\t00:01\n',
  });
  const notice = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const running = runBatches(context, [batch('j-0')]);

  await new Promise((resolve) => {
    setTimeout(resolve, 10);
  });
  expect(attempts.size).toBe(0);
  expect(notice).toHaveBeenCalledWith(expect.stringContaining('00:01'));
  notice.mockRestore();

  effects.advance(100_000);

  expect(await running).toStrictEqual({missing: [], stop: undefined});
  expect(attempts.size).toBe(1);
});

test('a call is held to what it reserved', async () => {
  const {context, effects} = world(() => ({}));

  await runBatches(context, [batch('j-0')]);

  const args = effects.spawned[0]?.args ?? [];

  expect(args[args.indexOf('--max-budget-usd') + 1]).toBe('3');
});

test('a killed call does not raise what the next one reserves', async () => {
  const {context, effects} = world(() => ({hangs: true}));

  await runBatches(context, [batch('j-0')]);

  expect(
    effects.spawned.map(({args}) => args[args.indexOf('--max-budget-usd') + 1])
  ).toStrictEqual(['3', '3']);
});

test('a signal ends the wait for a usage window', async () => {
  const {attempts, context, effects} = world(() => ({}), {
    window: 'five_hour\t95\t1796515300\tlive\t00:01\n',
  });
  const notice = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const running = runBatches(context, [batch('j-0')]);

  await new Promise((resolve) => {
    setTimeout(resolve, 10);
  });
  notice.mockRestore();
  effects.raise('SIGINT');

  const {stop} = await running;

  expect(stop?.reason).toBe('signal');
  expect(attempts.size).toBe(0);
});
