import {beforeEach, describe, expect, test} from 'vitest';
import {unfinishedPark} from '../audit-stop.js';
import {callWithRetry, createReadingGroup} from '../call-retry.js';
import type {CallResult, CallSpec} from '../model.js';
import {callModel, SILENCE_LIMIT_SECONDS} from '../model.js';
import {answers, FOLDER, limited, SPEC, START} from './call-retry-world.js';
import type {Child} from './call-retry-world.js';
import type {FakeEffects} from './fake-effects.js';
import {
  fakeEffects,
  flushMacrotask,
  modelContext,
  ok,
  pendingChild,
} from './fake-effects.js';

let effects: FakeEffects;
let untracked: string[];

// The children still running, by pid, so a kill ends them.
const hung = new Map<number, ReturnType<typeof pendingChild>>();

/** Moves the clock on in `stepSeconds`, letting each timer's work finish. */
const pass = async (seconds: number, stepSeconds = 5): Promise<void> => {
  for (let passed = 0; passed < seconds; passed += stepSeconds) {
    await flushMacrotask();
    effects.advance(stepSeconds * 1000);
  }

  await flushMacrotask();
};

const scripted = (children: Child[]): FakeEffects => {
  const fake = fakeEffects({
    onRun: ({args, command}) => {
      if (command === 'mv') {
        untracked = untracked.filter((file) => `/tree/${file}` !== args[0]);
      }

      if (args.includes('--porcelain')) {
        return ok(untracked.map((file) => `?? ${file}\n`).join(''));
      }

      return args.includes('ls-files') ?
          ok(untracked.map((file) => `${file}\0`).join(''))
        : undefined;
    },
    onSpawn: (spec) => {
      const child = children.shift();
      const running = pendingChild(500 + children.length);

      fake.files.set(
        spec.stdoutFile,
        (child?.prints ?? [])
          .map((line) => `${JSON.stringify(line)}\n`)
          .join('')
      );

      if (child?.leaves !== undefined) untracked.push(child.leaves);
      if (child?.hangs !== true) running.finish(child?.exitCode ?? 0);

      return running;
    },
    start: START,
  });
  const recordKill = fake.killGroup;

  fake.killGroup = (pid, signal) => {
    recordKill(pid, signal);
    hung.get(pid)?.finish(null);
  };

  const spawn = fake.spawnDetached;

  fake.spawnDetached = (spec) => {
    const child = spawn(spec);

    hung.set(child.pid, child as ReturnType<typeof pendingChild>);

    return child;
  };

  return fake;
};

const run = async (
  children: Child[],
  {
    isStopped = () => false,
    ...overrides
  }: Partial<Omit<CallSpec, 'deadlineSeconds'>> & {
    isStopped?: () => boolean;
  } = {}
): Promise<CallResult> => {
  effects = scripted(children);

  const model = modelContext(effects, FOLDER);

  return callWithRetry(
    {auditFolder: FOLDER, effects, isStopped},
    {...SPEC, ...overrides},
    async (spec) => callModel(model, {...spec, deadlineSeconds: 900})
  );
};

const calledSteps = (): string[] =>
  effects.spawned.map(({stdoutFile}) =>
    stdoutFile.replace(`${FOLDER}/calls/`, '').replace('.out.json', '')
  );

const events = (): string => effects.files.get(`${FOLDER}/events.jsonl`) ?? '';

beforeEach(() => {
  untracked = [];
  hung.clear();
});

describe('a call that hangs', () => {
  test('is stopped for its silence before its deadline and tried once more', async () => {
    const running = run([{hangs: true}, answers('ruled')]);

    await pass(SILENCE_LIMIT_SECONDS - 15, 15);
    expect(effects.signals).toEqual([]);

    await pass(15, 15);

    await expect(running).resolves.toMatchObject({
      isOk: true,
      isRetried: true,
      result: 'ruled',
    });
    expect(calledSteps()).toEqual(['judge-1', 'judge-1-rerun']);
    expect(events()).toContain('"isSilent":true');
  });

  test('is not tried again until every process it started is gone', async () => {
    const running = run([{hangs: true}, answers('ruled')]);
    let isAlive = true;

    effects.isGroupAlive = () => isAlive;

    await pass(SILENCE_LIMIT_SECONDS, 15);
    expect(effects.spawned).toHaveLength(1);

    isAlive = false;
    await pass(1, 1);
    await running;

    expect(effects.spawned).toHaveLength(2);
  });

  test('that writes files is not tried again while a command it started still runs', async () => {
    const running = run([{hangs: true}, answers('late')], {
      prepareRetry: () => 'start over',
      shape: 'agentWrite',
    });

    effects.isGroupAlive = () => true;

    await pass(SILENCE_LIMIT_SECONDS, 15);
    await pass(120, 1);

    await expect(running).resolves.toMatchObject({hasSurvivors: true});
    expect(effects.spawned).toHaveLength(1);
  });

  test('that dies with no result is undone and tried once more, not a third time', async () => {
    const dies: Child = {
      exitCode: 1,
      prints: [{session_id: 's', subtype: 'init', type: 'system'}],
    };

    await expect(
      run([dies, dies, answers('late')], {
        prepareRetry: () => 'start over',
        shape: 'agentWrite',
      })
    ).resolves.toMatchObject({
      isCutOff: true,
      isOk: false,
      isRetried: true,
      // An id printed before any model turn names no conversation to resume.
      record: {sessionId: ''},
    });
    expect(effects.spawned).toHaveLength(2);
    expect(effects.files.get(`${FOLDER}/calls/judge-1-rerun.prompt.txt`)).toBe(
      'start over'
    );
  });

  test('that hangs again is a timed-out failure, not tried a third time', async () => {
    const running = run([{hangs: true}, {hangs: true}, answers('late')]);

    await pass(SILENCE_LIMIT_SECONDS * 2 + 60, 15);

    await expect(running).resolves.toMatchObject({
      isOk: false,
      isRetried: true,
      isTimedOut: true,
      result: '',
    });
    expect(effects.spawned).toHaveLength(2);
  });

  test('a call that keeps writing runs to its deadline', async () => {
    const running = run([{hangs: true}, answers('ruled')]);
    const [spawned] = effects.spawned;

    for (let minute = 1; minute < 15; minute += 1) {
      await pass(60, 15);
      effects.files.set(spawned?.stdoutFile ?? '', '{}\n'.repeat(minute));
    }

    expect(effects.signals).toEqual([]);
    await pass(60, 15);
    await running;

    expect(calledSteps()).toEqual(['judge-1', 'judge-1-rerun']);
    expect(events()).not.toContain('isSilent');
  });

  test('a review, which prints only at its end, runs silent to its deadline and is tried once more', async () => {
    const running = run([{hangs: true}, answers('[]')], {kind: 'review'});

    await pass(885, 15);
    expect(effects.signals).toEqual([]);

    await pass(15, 15);

    await expect(running).resolves.toMatchObject({
      isOk: true,
      isRetried: true,
      result: '[]',
    });
    expect(calledSteps()).toEqual(['judge-1', 'judge-1-rerun']);
    expect(events()).not.toContain('isSilent');
  });

  test('is left to a caller that tries it again itself', async () => {
    const running = run([{hangs: true}], {ownsTimeoutRetry: true});

    await pass(SILENCE_LIMIT_SECONDS, 15);

    await expect(running).resolves.toMatchObject({isTimedOut: true});
    expect(effects.spawned).toHaveLength(1);
  });

  test('tries a call that writes again from the prompt that follows undoing the first', async () => {
    const running = run([{hangs: true}, answers('fixed')], {
      prepareRetry: () => 'start over',
      shape: 'agentWrite',
    });

    await pass(SILENCE_LIMIT_SECONDS, 15);
    await running;

    expect(effects.files.get(`${FOLDER}/calls/judge-1-rerun.prompt.txt`)).toBe(
      'start over'
    );
  });
});

describe('a rate-limited call', () => {
  test.each([
    ['a limit that names no end waits a minute', undefined, 60],
    ['a limit that ends in 200 seconds waits those', 200, 200],
  ])('%s, then tries once more', async (_title, resetSeconds, waited) => {
    const running = run([limited(resetSeconds), answers('ruled')]);

    await pass(waited - 5);
    expect(effects.spawned).toHaveLength(1);

    await pass(5);

    await expect(running).resolves.toMatchObject({
      isOk: true,
      isRetried: true,
      result: 'ruled',
    });
  });

  test('refused again stays rate-limited, not tried a third time', async () => {
    const running = run([limited(), limited(), answers('late')]);

    await pass(300);

    await expect(running).resolves.toMatchObject({
      isRateLimited: true,
      isRetried: true,
    });
    expect(effects.spawned).toHaveLength(2);
  });

  test('is not tried again when its limit ends hours from now', async () => {
    await expect(run([limited(3 * 3600)])).resolves.toMatchObject({
      isRateLimited: true,
    });
    expect(effects.spawned).toHaveLength(1);
  });

  test("is not tried again when it is a caller's own second try", async () => {
    await expect(run([limited()], {isFinalTry: true})).resolves.toMatchObject({
      isRateLimited: true,
    });
    expect(effects.spawned).toHaveLength(1);
  });

  test('ends its wait when the audit stops', async () => {
    let isStopped = false;
    const running = run([limited(600), answers('ruled')], {
      isStopped: () => isStopped,
    });

    await pass(10);
    isStopped = true;
    await pass(5);
    await running;

    expect(effects.now().getTime() - START.getTime()).toBeLessThan(60_000);
  });
});

test.each([
  ['the second try of a failed call', {}, ['judge-1']],
  ['a caller’s own second try', {isFinalTry: true}, []],
])(
  '%s waits for the other reading calls',
  async (_title, overrides, startedBeside) => {
    const group = createReadingGroup();
    const other: {finish?: () => void} = {};
    const running = group(
      false,
      async () =>
        new Promise<void>((resolve) => {
          other.finish = resolve;
        })
    );
    const started: string[] = [];
    const call = callWithRetry(
      {
        auditFolder: FOLDER,
        effects: scripted([]),
        group,
        isStopped: () => false,
      },
      {...SPEC, ...overrides},
      async (spec) => {
        started.push(spec.step);

        return {
          isOk: false,
          isRateLimited: false,
          isTimedOut: started.length === 1 && spec.isFinalTry !== true,
        } as CallResult;
      }
    );

    await flushMacrotask();
    const beforeOtherSettled = [...started];

    other.finish?.();
    await running;
    await call;

    expect(beforeOtherSettled).toEqual(startedBeside);
    expect(started).toHaveLength(startedBeside.length + 1);
  }
);

describe('a read-only call that leaves a new file in the tree', () => {
  test('has it moved out of the tree and is tried once more', async () => {
    await expect(
      run([{...answers('ruled'), leaves: 'notes.md'}, answers('ruled again')])
    ).resolves.toMatchObject({isRetried: true, result: 'ruled again'});
    expect(effects.runs).toContainEqual(
      expect.objectContaining({
        args: ['/tree/notes.md', `${FOLDER}/set-aside/XXXXXX/notes.md`],
        command: 'mv',
      })
    );
    expect(untracked).toEqual([]);
  });

  test('is tried again, and only its own files moved, beside a file already untracked', async () => {
    untracked = ['kept.txt'];

    await expect(
      run([{...answers('ruled'), leaves: 'notes.md'}, answers('ruled again')])
    ).resolves.toMatchObject({isRetried: true, result: 'ruled again'});
    expect(untracked).toEqual(['kept.txt']);
  });

  test('parks the audit when it leaves one again', async () => {
    await expect(
      run([
        {...answers('ruled'), leaves: 'notes.md'},
        {...answers('ruled'), leaves: 'more.md'},
      ])
    ).rejects.toMatchObject({
      isUnfinishedOnly: true,
      message: unfinishedPark('a read-only step changed the tree').message,
      verdict: 'parked',
    });
    expect(effects.spawned).toHaveLength(2);
  });
});
