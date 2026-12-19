import {expect, test, vi} from 'vitest';
import path from 'node:path';
import {fakeEffects, ok} from '../audit/__tests__/fake-effects.js';
import type {DetachedSpec} from '../audit/effects.js';
import {readAnswer, readSpend} from './run-store.js';
import {runBatches} from './runner.js';
import type {Batch, RunContext} from './runner.js';

const RUN = '/ledger/runs/r1';

type Answer = {cost?: number; error?: string; hangs?: boolean; rows?: unknown};

const batch = (id: string, over: Partial<Batch> = {}): Batch => ({
  brief: 'judge',
  gate: (_asked, answer) =>
    Array.isArray(answer) ?
      {isOk: true, rejected: [], rows: answer}
    : {isOk: false, problem: 'not a list'},
  id,
  input: [{id}],
  kind: 'judge',
  model: 'sonnet',
  root: '/tree',
  stage: 'judge-prose',
  units: 1,
  ...over,
});

/** Two rows, of which an answer may leave some marked bad. */
const twoRows = () =>
  batch('j-0', {
    gate: (_asked, answer) => {
      const rows = answer as {id: string; isBad?: boolean}[];

      return {
        isOk: true,
        rejected: rows
          .filter(({isBad}) => isBad)
          .map(({id}) => ({id, problem: 'bad'})),
        rows: rows.filter(({isBad}) => !isBad),
      };
    },
    input: [{id: 'a'}, {id: 'b'}],
  });

const ids = (count: number) =>
  Array.from({length: count}, (_item, index) => `j-${index}`);

/** A world where each call writes `answers(id, attempt)` and exits. */
const world = (
  answers: (id: string, attempt: number) => Answer,
  {window = ''}: {window?: string} = {}
) => {
  const attempts = new Map<string, number>();
  const live = {most: 0, now: 0};
  const effects = fakeEffects({
    onRun: ({args}) => (args.includes('windows') ? ok(window) : undefined),
    onSpawn: (spec: DetachedSpec, fake) => {
      const folder = path.dirname(spec.stdoutFile);
      const id = path.basename(path.dirname(folder));
      const attempt = (attempts.get(id) ?? 0) + 1;
      const {cost = 0.1, error, hangs, rows = []} = answers(id, attempt);

      attempts.set(id, attempt);
      live.now += 1;
      live.most = Math.max(live.most, live.now);

      return {
        exited: new Promise((resolve) => {
          setTimeout(() => {
            live.now -= 1;

            if (hangs) {
              fake.advance(3_600_000);
              resolve({code: null, signal: 'SIGTERM'});

              return;
            }

            fake.files.set(
              spec.stdoutFile,
              JSON.stringify({
                is_error: error !== undefined,
                result: error ?? 'done',
                total_cost_usd: cost,
              })
            );
            fake.files.set(path.join(folder, 'out.json'), JSON.stringify(rows));
            resolve({code: error === undefined ? 0 : 1, signal: null});
          }, 1);
        }),
        pid: 100,
      };
    },
  });

  effects.files.set('/repo/.gaia/cli/src/truth/briefs/judge.md', 'Judge.');

  const context: RunContext = {
    children: new Set(),
    effects,
    isPastProjection: false,
    limitUsd: 100,
    repoRoot: '/repo',
    runFolder: RUN,
    stages: [{id: 'judge-prose', priorRate: 0.1, totalUnits: 1000}],
  };

  return {attempts, context, effects, live};
};

test('three calls run at a time and each answer is kept', async () => {
  const {context, effects, live} = world(() => ({rows: [{id: 'a'}]}));
  const result = await runBatches(
    context,
    ids(7).map((id) => batch(id))
  );

  expect(result).toStrictEqual({missing: [], stop: undefined});
  expect(live.most).toBe(3);
  expect(readAnswer(effects, RUN, 'j-6')).toStrictEqual([{id: 'a'}]);
});

test('a rejected answer is asked for once more, then reported missing', async () => {
  const {attempts, context, effects} = world((id, attempt) => ({
    rows: id === 'j-1' || (id === 'j-0' && attempt === 1) ? 'nothing' : [],
  }));
  const result = await runBatches(
    context,
    ids(3).map((id) => batch(id))
  );

  expect(attempts.get('j-0')).toBe(2);
  expect(attempts.get('j-1')).toBe(2);
  expect(result.missing).toStrictEqual(['j-1']);
  expect(readAnswer(effects, RUN, 'j-1')).toBeUndefined();
});

test('only the rows a gate rejected are asked for again', async () => {
  const {context, effects} = world((_id, attempt) => ({
    rows: attempt === 1 ? [{id: 'a'}, {id: 'b', isBad: true}] : [{id: 'b'}],
  }));
  const result = await runBatches(context, [twoRows()]);

  expect(effects.files.get(`${RUN}/calls/j-0/2/in.json`)).toBe('[{"id":"b"}]');
  expect(readAnswer(effects, RUN, 'j-0')).toStrictEqual([{id: 'a'}, {id: 'b'}]);
  expect(result.missing).toStrictEqual([]);
});

test('a finding set aside is recorded and nothing is asked again', async () => {
  const {attempts, context, effects} = world(() => ({rows: [{line: 1}]}));
  const result = await runBatches(context, [
    batch('j-0', {
      gate: (_asked, answer) => ({
        isOk: true,
        rejected: [{id: 'wiki/a.md:9', problem: 'is outside its range'}],
        rows: answer as unknown[],
      }),
      input: [{path: 'wiki/a.md'}],
    }),
  ]);

  expect(result).toStrictEqual({missing: [], stop: undefined});
  expect(attempts.get('j-0')).toBe(1);
  expect(readSpend(effects, RUN).unitsByStage).toStrictEqual({
    'judge-prose': 1,
  });
  expect(effects.files.get(`${RUN}/events.jsonl`)).toContain(
    'wiki/a.md:9 is outside its range'
  );
});

test('the extraction is told every kind of claim', async () => {
  const {context, effects} = world(() => ({}));
  let prompt = '';
  const {files, spawnDetached} = effects;

  effects.spawnDetached = (spec) => {
    prompt = spec.args[1] ?? '';

    return spawnDetached(spec);
  };
  files.set(
    '/repo/.gaia/cli/src/truth/briefs/extract.md',
    'Kinds:\n\n{{KINDS}}\n'
  );
  await runBatches(context, [batch('e-0', {brief: 'extract'})]);

  expect(prompt).toContain('- `exit-code`: what a command exits with');
  expect(prompt).not.toContain('{{');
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

test('a measured projection past the limit stops the run, unless it is told to go on', async () => {
  const dear = world(() => ({cost: 0.5}));
  const result = await runBatches(
    dear.context,
    ids(30).map((id) => batch(id))
  );

  expect(result.stop?.reason).toBe('projection');
  expect(dear.attempts.size).toBeLessThan(15);

  const allowed = world(() => ({cost: 0.5}));

  expect(
    await runBatches(
      {...allowed.context, isPastProjection: true},
      ids(30).map((id) => batch(id))
    )
  ).toStrictEqual({missing: [], stop: undefined});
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

test('a weekly window at 90% stops the run before the next call', async () => {
  const {attempts, context} = world(() => ({}), {
    window: 'seven_day\t91\t1797900000\tlive\tWed 08:00\n',
  });
  const result = await runBatches(context, [batch('j-0')]);

  expect(result.stop?.reason).toBe('usage');
  expect(attempts.size).toBe(0);
});

test('money spent in an earlier stage still counts toward the usage window', async () => {
  const {attempts, context} = world(() => ({cost: 60}), {
    window: 'seven_day\t86\t1797900000\tlive\tWed 08:00\n',
  });
  const dearRun = {...context, limitUsd: 1000};

  await runBatches(dearRun, [batch('j-0')]);

  const result = await runBatches(dearRun, [batch('w-0')]);

  expect(result.stop?.reason).toBe('usage');
  expect(attempts.has('w-0')).toBe(false);
});

test('a judged tree that changed stops the run', async () => {
  const {context, effects} = world(() => ({}));
  let reads = 0;

  effects.run = (_command, args) => {
    if (args.includes('--porcelain')) reads += 1;

    return ok(args.includes('--porcelain') && reads > 1 ? ' M a.sh' : '');
  };

  const result = await runBatches(context, [batch('j-0')]);

  expect(result.stop?.reason).toBe('tree');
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

test('three batches in a row that fail twice stop the run', async () => {
  const {attempts, context} = world(() => ({rows: 'nothing'}));
  const result = await runBatches(
    context,
    ids(12).map((id) => batch(id))
  );

  expect(result.stop?.reason).toBe('failures');
  expect(attempts.size).toBeLessThan(7);
});

test('batches whose first call was accepted in part never stop the run', async () => {
  const {context} = world((_id, attempt) =>
    attempt === 1 ?
      {rows: [{id: 'a'}, {id: 'b', isBad: true}]}
    : {error: 'spending limit'}
  );
  const result = await runBatches(
    context,
    ids(6).map((id) => ({...twoRows(), id}))
  );

  expect(result.stop).toBeUndefined();
  expect(result.missing).toHaveLength(6);
});

test('rows whose last answer was refused whole are reported, not asked for again', async () => {
  const {context, effects} = world((_id, attempt) => ({
    rows: attempt === 1 ? [{id: 'a'}, {id: 'b', isBad: true}] : 'nothing',
  }));
  const batches = ids(6).map((id) => ({
    ...twoRows(),
    gate: (asked: readonly unknown[], answer: unknown) =>
      Array.isArray(answer) ?
        twoRows().gate(asked, answer)
      : {isOk: false as const, problem: 'not a list'},
    id,
  }));
  const result = await runBatches(context, batches);

  expect(result.stop).toBeUndefined();
  expect(new Set(result.missing)).toStrictEqual(
    new Set(ids(6).map((id) => `${id}:b`))
  );

  expect(await runBatches(context, batches)).toStrictEqual({
    missing: [],
    stop: undefined,
  });
  expect(effects.spawned).toHaveLength(12);
});

test('resumed batches that get nothing more stop the run', async () => {
  const {context} = world((_id, attempt) =>
    attempt === 1 ?
      {rows: [{id: 'a'}, {id: 'b', isBad: true}]}
    : {error: 'signed out'}
  );
  const batches = ids(6).map((id) => ({...twoRows(), id}));

  await runBatches(context, batches);

  const resumed = await runBatches(context, batches);

  expect(resumed.stop?.reason).toBe('failures');
});

test('resumed batches whose last row stays rejected never stop the run', async () => {
  const {context} = world((_id, attempt) => {
    if (attempt === 1) return {rows: [{id: 'a'}, {id: 'b', isBad: true}]};

    return attempt === 2 ?
        {error: 'spending limit'}
      : {rows: [{id: 'b', isBad: true}]};
  });
  const batches = ids(6).map((id) => ({...twoRows(), id}));

  await runBatches(context, batches);

  const resumed = await runBatches(context, batches);

  expect(resumed.stop).toBeUndefined();
  expect(resumed.missing).toContain('j-0:b');
});

test('a signal stops the calls that run and starts no more', async () => {
  const {attempts, context, effects} = world(() => ({}));
  const running = runBatches(
    context,
    ids(9).map((id) => batch(id))
  );

  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  effects.raise('SIGINT');

  const result = await running;

  expect(result.stop?.reason).toBe('signal');
  expect(effects.signals).toContainEqual({pid: 100, signal: 'SIGINT'});
  expect(attempts.size).toBe(3);
});

test('the answer of a call that ended in an error is never used', async () => {
  const {context, effects} = world(() => ({
    error: 'spending limit',
    rows: [{id: 'a'}],
  }));
  const result = await runBatches(context, [batch('j-0')]);

  expect(result.missing).toStrictEqual(['j-0']);
  expect(readAnswer(effects, RUN, 'j-0')).toBeUndefined();
});

test('a call is held to what it reserved', async () => {
  const {context, effects} = world(() => ({}));

  await runBatches(context, [batch('j-0')]);

  const args = effects.spawned[0]?.args ?? [];

  expect(args[args.indexOf('--max-budget-usd') + 1]).toBe('3');
});

test('a stop between two attempts keeps what was accepted, and a resume asks for the rest', async () => {
  const {context, effects} = world((_id, attempt) => ({
    cost: 3,
    rows: attempt === 1 ? [{id: 'a'}, {id: 'b', isBad: true}] : [{id: 'b'}],
  }));
  const stopped = await runBatches({...context, limitUsd: 5}, [twoRows()]);

  expect(stopped.stop?.reason).toBe('budget');
  expect(readAnswer(effects, RUN, 'j-0')).toStrictEqual([{id: 'a'}]);

  const resumed = await runBatches(context, [twoRows()]);

  expect(resumed).toStrictEqual({missing: [], stop: undefined});
  expect(effects.files.get(`${RUN}/calls/j-0/2/in.json`)).toBe('[{"id":"b"}]');
  expect(readAnswer(effects, RUN, 'j-0')).toStrictEqual([{id: 'a'}, {id: 'b'}]);

  await runBatches(context, [twoRows()]);

  expect(effects.spawned).toHaveLength(2);
});

test('a signal during the second call leaves its rows for the resume', async () => {
  const {context, effects} = world((_id, attempt) => {
    if (attempt === 2) effects.raise('SIGINT');

    return attempt === 1 ?
        {rows: [{id: 'a'}, {id: 'b', isBad: true}]}
      : {rows: [{id: 'b'}], ...(attempt === 2 && {error: 'killed'})};
  });
  const stopped = await runBatches(context, [twoRows()]);

  expect(stopped.stop?.reason).toBe('signal');

  const resumed = await runBatches(context, [twoRows()]);

  expect(resumed).toStrictEqual({missing: [], stop: undefined});
  expect(readAnswer(effects, RUN, 'j-0')).toStrictEqual([{id: 'a'}, {id: 'b'}]);
});

test('rows whose last call failed outright are still owed', async () => {
  const {context, effects} = world((_id, attempt) => {
    if (attempt === 1) return {rows: [{id: 'a'}, {id: 'b', isBad: true}]};

    return attempt < 5 ? {error: 'signed out'} : {rows: [{id: 'b'}]};
  });

  for (let run = 1; run <= 2; run += 1) {
    const {missing} = await runBatches(context, [twoRows()]);

    expect(missing).toStrictEqual(['j-0']);
  }

  expect(await runBatches(context, [twoRows()])).toStrictEqual({
    missing: [],
    stop: undefined,
  });
  expect(readAnswer(effects, RUN, 'j-0')).toStrictEqual([{id: 'a'}, {id: 'b'}]);
});

test('an answer left by a call that was cut off is never read', async () => {
  const {context, effects} = world(() => ({rows: [{id: 'new'}]}));

  effects.files.set(`${RUN}/calls/j-0/1/in.json`, '[]');
  effects.files.set(`${RUN}/calls/j-0/1/out.json`, '[{"id":"old"}]');
  await runBatches(context, [batch('j-0')]);

  expect(effects.files.get(`${RUN}/calls/j-0/1/out.json`)).toContain('old');
  expect(readAnswer(effects, RUN, 'j-0')).toStrictEqual([{id: 'new'}]);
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
