import {afterEach, describe, expect, onTestFinished, test, vi} from 'vitest';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {
  acquireStorybookLock,
  describeHeldLock,
  isEntryHeld,
  readStartTime,
} from '../.playwright/storybook-lock';
import type {StorybookLock} from '../.playwright/storybook-lock';
import {
  findLaunchers,
  findRefusal,
  runSteps,
  startSupervisedStep,
  storybookSteps,
  watchLaunchers,
} from '../.playwright/storybook-steps';
import {
  isProcessAlive,
  readProcessStatFields,
} from '../.playwright/worker-server';

// Every export keeps its behavior until a test stages it.
vi.mock('../.playwright/worker-server', {spy: true});

const createLockDirectory = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gaia-lock-'));
  onTestFinished(() => {
    fs.rmSync(directory, {force: true, recursive: true});
  });

  return directory;
};

const sleepers: ReturnType<typeof spawnSleeper>[] = [];

const spawnSleeper = (script = 'setInterval(() => {}, 1000)') =>
  spawn(process.execPath, ['-e', script]);

const startHolder = (): number => {
  const sleeper = spawnSleeper();
  sleepers.push(sleeper);

  return sleeper.pid!;
};

const writeEntry = (directory: string, pid: number, startTime: string) => {
  fs.writeFileSync(path.join(directory, String(pid)), startTime);
};

const releaseLock = (lock: StorybookLock) => {
  if (lock.kind === 'acquired') lock.release();
};

afterEach(() => {
  for (const sleeper of sleepers.splice(0)) sleeper.kill('SIGKILL');
});

// Real processes hold the lock, so the start-time and liveness reads run
// unless a test stages them.
describe('the lock one checkout’s builds and runs share', () => {
  test('refuses a second holder until the first releases', async () => {
    const directory = createLockDirectory();
    const [firstPid, secondPid] = [startHolder(), startHolder()];
    const first = await acquireStorybookLock(directory, firstPid);

    await expect(
      acquireStorybookLock(directory, secondPid)
    ).resolves.toStrictEqual({
      entry: path.join(directory, String(firstPid)),
      holderPid: firstPid,
      kind: 'held',
    });

    releaseLock(first);

    await expect(
      acquireStorybookLock(directory, secondPid)
    ).resolves.toMatchObject({kind: 'acquired'});
  });

  test('a killed holder blocks nothing', async () => {
    const directory = createLockDirectory();
    await acquireStorybookLock(directory, startHolder());
    const [killed] = sleepers;
    const exited = once(killed, 'exit');
    killed.kill('SIGKILL');
    await exited;

    await expect(
      acquireStorybookLock(directory, startHolder())
    ).resolves.toMatchObject({kind: 'acquired'});
  });

  test('a PID that now names another process blocks nothing', async () => {
    const directory = createLockDirectory();
    writeEntry(directory, startHolder(), 'Thu Jan  1 00:00:00 1970');

    await expect(
      acquireStorybookLock(directory, startHolder())
    ).resolves.toMatchObject({kind: 'acquired'});
  });

  // The first check is faked, so the start-time read meets a holder already
  // gone. The caller's PID is the higher one, which never retries: a retry
  // would find the holder gone and hide a failure.
  test('a holder that exits while it is checked blocks nothing', async () => {
    const directory = createLockDirectory();
    const exited = spawnSync(process.execPath, ['-e', '']);
    writeEntry(directory, exited.pid, 'Thu Jan  1 00:00:00 1970');
    vi.mocked(isProcessAlive).mockReturnValueOnce(true);

    await expect(
      acquireStorybookLock(directory, exited.pid + 1)
    ).resolves.toMatchObject({kind: 'acquired'});
  });

  // A zombie still has a start time, so only the second check can tell.
  test('a holder that exits with its start time still readable blocks nothing', async () => {
    const directory = createLockDirectory();
    const holderPid = startHolder();
    writeEntry(directory, holderPid, readStartTime(holderPid)!);
    onTestFinished(() => {
      vi.mocked(isProcessAlive).mockReset();
    });
    vi.mocked(isProcessAlive)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);

    await expect(
      acquireStorybookLock(directory, startHolder())
    ).resolves.toMatchObject({kind: 'acquired'});
  });

  // Claims to be Linux, so the start-time read is one a test can make fail.
  test('a running holder whose start time cannot be read still blocks', async () => {
    const directory = createLockDirectory();
    const holderPid = startHolder();
    writeEntry(directory, holderPid, 'Thu Jan  1 00:00:00 1970');
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', {...platform, value: 'linux'});
    vi.mocked(readProcessStatFields).mockImplementation(() => {
      throw new Error('unreadable');
    });
    onTestFinished(() => {
      vi.mocked(readProcessStatFields).mockReset();
      Object.defineProperty(process, 'platform', platform);
    });

    await expect(
      acquireStorybookLock(directory, startHolder())
    ).resolves.toMatchObject({holderPid, kind: 'held'});
  });

  // Two that start together each see the other's file; the higher PID backs out.
  test('the lower PID waits for the higher one to back out', async () => {
    const directory = createLockDirectory();
    const holders = [startHolder(), startHolder()];
    const lowerPid = Math.min(...holders);
    const higherPid = Math.max(...holders);
    writeEntry(directory, higherPid, readStartTime(higherPid)!);
    setTimeout(() => {
      fs.rmSync(path.join(directory, String(higherPid)));
    }, 150);

    await expect(
      acquireStorybookLock(directory, lowerPid)
    ).resolves.toMatchObject({kind: 'acquired'});
  });

  test('a refused run is told what holds the lock and what to do', () => {
    expect(describeHeldLock(4321, '/lock/4321')).toMatch(
      /run is in progress .*\(PID 4321\).*Wait for that run to end.*delete \/lock\/4321/
    );
  });
});

// A file blocks while its process lives, unless both start times are known and
// differ.
test.each([
  [true, 'then', 'then', true],
  [true, 'then', 'now', false],
  [true, 'then', undefined, true],
  [true, '', 'then', true],
  [true, '', 'now', true],
  [true, '', undefined, true],
  [false, 'then', 'then', false],
  [false, 'then', 'now', false],
  [false, 'then', undefined, false],
  [false, '', 'then', false],
  [false, '', 'now', false],
  [false, '', undefined, false],
])(
  'alive %s, recorded "%s", current %s: held %s',
  (isAlive, recordedStartTime, currentStartTime, expected) => {
    expect(isEntryHeld({currentStartTime, isAlive, recordedStartTime})).toBe(
      expected
    );
  }
);

const LOCKS = {
  acquired: {kind: 'acquired', release: () => {}},
  held: {entry: '/lock/7', holderPid: 7, kind: 'held'},
  inherited: undefined,
} satisfies Record<string, StorybookLock | undefined>;

// A held lock refuses any run; otherwise a build refuses under a serving
// server; everything else runs.
test.each([
  ['held', 'build', 'serving', 'lock'],
  ['held', 'build', 'quiet', 'lock'],
  ['held', 'test', 'serving', 'lock'],
  ['held', 'test', 'quiet', 'lock'],
  ['acquired', 'build', 'serving', 'server'],
  ['acquired', 'build', 'quiet', 'none'],
  ['acquired', 'test', 'serving', 'none'],
  ['acquired', 'test', 'quiet', 'none'],
  ['inherited', 'build', 'serving', 'server'],
  ['inherited', 'build', 'quiet', 'none'],
  ['inherited', 'test', 'serving', 'none'],
  ['inherited', 'test', 'quiet', 'none'],
] as const)(
  '%s lock, %s, server %s: refused by %s',
  async (lock, mode, server, refusedBy) => {
    const refusal = await findRefusal({
      findServingRun: async () =>
        server === 'serving' ? 'server refusal' : undefined,
      lock: LOCKS[lock],
      mode,
    });
    const expected = {
      lock: describeHeldLock(7, '/lock/7'),
      none: undefined,
      server: 'server refusal',
    };

    expect(refusal).toBe(expected[refusedBy]);
  }
);

test('a run builds Storybook before Playwright, keeping its arguments', () => {
  expect(storybookSteps('test', ['--ui'])).toStrictEqual([
    ['build-storybook'],
    ['exec', 'playwright', 'test', '--ui'],
  ]);
});

// Signals reach the listeners directly: raising a real one would hit Vitest.
const startSignaledRun = (
  script = 'setInterval(() => {}, 1000)',
  interruptGraceMilliseconds?: number,
  launchers?: number[]
) => {
  const listeners = new Map<NodeJS.Signals, (signal: NodeJS.Signals) => void>();
  const startStep = vi.fn(() => {
    const sleeper = spawnSleeper(script);
    sleepers.push(sleeper);

    return sleeper;
  });
  const exitCode = runSteps({
    interruptGraceMilliseconds,
    launchers,
    signals: {
      off: (signal) => listeners.delete(signal),
      on: (signal, listener) => listeners.set(signal, listener),
    },
    startStep,
    steps: [['first'], ['second']],
  });

  const raise = (signal: NodeJS.Signals) => {
    listeners.get(signal)!(signal);
  };

  return {exitCode, raise, startStep};
};

describe('a signal to the wrapper alone', () => {
  test.each(['SIGHUP', 'SIGTERM'] as const)(
    '%s stops the step and starts no other',
    async (signal) => {
      const {exitCode, raise, startStep} = startSignaledRun();
      raise(signal);

      await expect(exitCode).resolves.toBe(1);
      expect(startStep).toHaveBeenCalledTimes(1);
    }
  );

  test('SIGINT is not passed on, and starts no other step', async () => {
    const {exitCode, raise, startStep} = startSignaledRun();
    const [child] = sleepers;
    raise('SIGINT');
    // Long enough for a signal that was sent to end the step.
    await delay(200);

    expect(child.signalCode).toBeNull();

    child.kill('SIGKILL');

    await expect(exitCode).resolves.toBe(1);
    expect(startStep).toHaveBeenCalledTimes(1);
  });

  // Ctrl-C ends `pnpm` while the step below it is still cleaning up.
  test.each([
    ['no SIGINT', [], 'SIGTERM'],
    ['a SIGINT', ['SIGINT'], null],
  ] as const)(
    'a launcher that dies after %s sends the step %s',
    async (_label, interrupts, sent) => {
      const launcherId = startHolder();
      const {exitCode, raise} = startSignaledRun(undefined, undefined, [
        launcherId,
      ]);
      const step = sleepers.at(-1)!;
      for (const interrupt of interrupts) raise(interrupt);
      process.kill(launcherId, 'SIGKILL');
      // Past several of the watch's intervals.
      await delay(1500);

      expect(step.signalCode).toBe(sent);

      step.kill('SIGKILL');

      await expect(exitCode).resolves.toBe(1);
    }
  );

  // `kill -INT <pid>` reaches the wrapper only.
  test('a step still running after a SIGINT is stopped', async () => {
    const {exitCode, raise} = startSignaledRun(undefined, 100);
    raise('SIGINT');

    await expect(exitCode).resolves.toBe(1);
  });

  test('after Ctrl-C the run waits for what outlives the step', async () => {
    const {exitCode, raise} = startSignaledRun(`
      const {spawn} = require('node:child_process');
      const below = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1000)'], {stdio: 'ignore'});
      console.log(below.pid);
      setInterval(() => {}, 1000);
    `);
    const [step] = sleepers;
    const [output] = (await once(step.stdout, 'data')) as [Buffer];
    raise('SIGINT');
    step.kill('SIGKILL');

    await expect(exitCode).resolves.toBe(1);
    expect(isProcessAlive(Number(output.toString()))).toBe(false);
  });

  test('a step that exits 0 after Ctrl-C still stops the run', async () => {
    const {exitCode, raise, startStep} = startSignaledRun(
      'setTimeout(() => {}, 200)'
    );
    raise('SIGINT');

    await expect(exitCode).resolves.toBe(1);
    expect(startStep).toHaveBeenCalledTimes(1);
  });

  // `pnpm`'s launcher exits on a signal and leaves what it started running.
  test('SIGTERM reaches what the step started, not only the step', async () => {
    const {exitCode, raise} = startSignaledRun(`
      const {spawn} = require('node:child_process');
      const below = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'ignore'});
      console.log(below.pid);
    `);
    const [step] = sleepers;
    const [output] = (await once(step.stdout, 'data')) as [Buffer];
    const belowId = Number(output.toString());
    onTestFinished(() => {
      if (isProcessAlive(belowId)) process.kill(belowId, 'SIGKILL');
    });
    raise('SIGTERM');

    await expect(exitCode).resolves.toBe(1);
    expect(isProcessAlive(belowId)).toBe(false);
  });
});

// A step that records its PID, and is killed after the test if still running.
const createRecordingStep = () => {
  const idFile = path.join(createLockDirectory(), 'step');
  const script = `require('node:fs').writeFileSync(${JSON.stringify(idFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
  const readStepId = () => Number(fs.readFileSync(idFile, 'utf8'));
  onTestFinished(() => {
    if (fs.existsSync(idFile) && isProcessAlive(readStepId())) {
      process.kill(readStepId(), 'SIGKILL');
    }
  });

  return {readStepId, script};
};

const packageDirectory = path.resolve(import.meta.dirname, '..');
const WAIT = {interval: 100, timeout: 10_000};

// The caller signals the supervisor only, as when it cannot list the command.
test('a SIGTERM to the supervisor alone reaches its command', async () => {
  const {readStepId, script} = createRecordingStep();
  const command = [process.execPath, '-e', script];
  const supervisor = startSupervisedStep(command, {cwd: packageDirectory});
  await vi.waitFor(() => {
    expect(readStepId()).toBeGreaterThan(0);
  }, WAIT);
  supervisor.kill('SIGTERM');

  await vi.waitFor(() => {
    expect(isProcessAlive(readStepId())).toBe(false);
  }, WAIT);
}, 25_000);

// No handler runs in a SIGKILLed wrapper, so a real one is killed here.
test('a killed wrapper leaves nothing of its step running', async () => {
  const {readStepId, script} = createRecordingStep();
  const wrapper = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `const {startSupervisedStep} = await import('./.playwright/storybook-steps.ts');
      startSupervisedStep(${JSON.stringify([process.execPath, '-e', script])});`,
    ],
    {cwd: packageDirectory, stdio: 'ignore'}
  );
  sleepers.push(wrapper as ReturnType<typeof spawnSleeper>);
  await vi.waitFor(() => {
    expect(readStepId()).toBeGreaterThan(0);
  }, WAIT);
  wrapper.kill('SIGKILL');

  await vi.waitFor(() => {
    expect(isProcessAlive(readStepId())).toBe(false);
  }, WAIT);
}, 25_000);

// Killing any `pnpm` above the wrapper passes no signal down to it.
test('a run notices that a `pnpm` above it was killed', async () => {
  const table = [
    '    1     0 /sbin/init',
    '   10     1 -zsh',
    '   20    10 node /usr/local/bin/pnpm pw',
    '   30    20 sh -c pnpm -C apps/web pw',
    '   40    30 /cache/pnpm/pnpm-native -C apps/web pw',
    '   50    40 sh -c tsx .playwright/storybook-run.ts test',
    '   60    50 node /repo/node_modules/.bin/tsx storybook-run.ts test',
    '   70    60 node storybook-run.ts test',
  ].join('\n');

  // Up to the outermost `pnpm`, so the shell that ran it is not watched.
  expect(findLaunchers(table, 70)).toStrictEqual([60, 50, 40, 30, 20]);

  // A `pnpm` that died before the table was read leaves its shell under PID 1.
  const orphaned = [
    '    1     0 /sbin/init',
    '   60     1 sh -c tsx .playwright/storybook-run.ts test',
    '   70    60 node storybook-run.ts test',
  ].join('\n');

  expect(findLaunchers(orphaned, 70, 'pnpm/12')).toBeUndefined();
  expect(findLaunchers(orphaned, 70)).toStrictEqual([]);
  expect(
    findLaunchers(orphaned.replace('/sbin/init', 'pnpm pw'), 70, 'pnpm/12')
  ).toStrictEqual([]);

  const launcher = spawnSleeper();
  sleepers.push(launcher);
  const onGone = vi.fn(() => true);
  watchLaunchers([process.pid, launcher.pid!], onGone);
  launcher.kill('SIGKILL');

  await vi.waitFor(
    () => {
      expect(onGone).toHaveBeenCalledExactlyOnceWith();
    },
    {interval: 100, timeout: 5000}
  );
});
