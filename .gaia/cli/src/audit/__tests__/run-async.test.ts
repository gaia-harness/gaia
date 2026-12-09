import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {MAX_GIT_BUFFER_BYTES} from '../../util/git-buffer.js';
import {realEffects} from '../effects.js';
import {killLiveChildren} from '../supervise.js';

// Bounds are seconds wide against tens of milliseconds of real work, so a
// loaded CI runner stays green; each failure mode they catch is a 30-second
// hang.
const SETTLE_BOUND_MILLISECONDS = 8000;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

const waitForFile = async (file: string): Promise<string> => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (existsSync(file) && readFileSync(file, 'utf8').trim() !== '') {
      return readFileSync(file, 'utf8').trim();
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
  }

  throw new Error(`${file} was never written`);
};

describe('realEffects.runAsync', () => {
  const scratch: {directory: string} = {directory: ''};

  beforeEach(() => {
    scratch.directory = mkdtempSync(path.join(tmpdir(), 'run-async-'));
  });

  afterEach(() => {
    rmSync(scratch.directory, {force: true, recursive: true});
  });

  test('a long step is a live child while it runs and leaves the registry when it ends, keeping its exit status and output', async () => {
    const children = new Set<number>();
    const running = realEffects.runAsync(
      'bash',
      ['-c', 'sleep 0.3; echo out; echo err >&2; exit 3'],
      {children}
    );

    expect(children.size).toBe(1);

    const result = await running;

    expect(result).toEqual({exitCode: 3, stderr: 'err\n', stdout: 'out\n'});
    expect(children.size).toBe(0);
  });

  test('an interrupt while a long step runs kills its whole group and the step settles', async () => {
    const children = new Set<number>();
    const pidFile = path.join(scratch.directory, 'grandchild.pid');
    const started = Date.now();
    const running = realEffects.runAsync(
      'bash',
      ['-c', `sleep 30 & echo $! > "${pidFile}"; wait`],
      {children}
    );
    const grandchild = Number(await waitForFile(pidFile));

    killLiveChildren({children, effects: realEffects}, 'SIGKILL');

    const result = await running;

    expect(Date.now() - started).toBeLessThan(SETTLE_BOUND_MILLISECONDS);
    expect(result.exitCode).not.toBe(0);
    expect(children.size).toBe(0);
    // A killed grandchild answers signal 0 until init reaps it, which lags
    // under load.
    await vi.waitFor(
      () => {
        expect(isAlive(grandchild)).toBe(false);
      },
      {timeout: 5000}
    );
  }, 20_000);

  test('a step past its deadline exits 124 and says so on stderr', async () => {
    const started = Date.now();
    const result = await realEffects.runAsync('sleep', ['30'], {
      timeoutSeconds: 1,
    });

    expect(Date.now() - started).toBeLessThan(SETTLE_BOUND_MILLISECONDS);
    expect(result.exitCode).toBe(124);
    expect(result.stderr.trim()).toBe('timed out after 1s');
  }, 20_000);

  test('a step inside its deadline keeps its own exit status', async () => {
    const result = await realEffects.runAsync('false', [], {
      timeoutSeconds: 5,
    });

    expect(result).toEqual({exitCode: 1, stderr: '', stdout: ''});
  });

  test('a grandchild left holding stdout does not hold the step open', async () => {
    const started = Date.now();
    const result = await realEffects.runAsync(
      'bash',
      ['-c', '(sleep 30) & echo done'],
      {timeoutSeconds: 60}
    );

    expect(Date.now() - started).toBeLessThan(SETTLE_BOUND_MILLISECONDS);
    expect(result).toEqual({exitCode: 0, stderr: '', stdout: 'done\n'});
  }, 20_000);

  test('a grandchild that ignores TERM with its output redirected is killed before the step settles', async () => {
    const pidFile = path.join(scratch.directory, 'stubborn.pid');
    const result = await realEffects.runAsync('bash', [
      '-c',
      `bash -c 'trap "" TERM; echo $$ > "${pidFile}"; sleep 30' >/dev/null 2>&1 & while [ ! -s "${pidFile}" ]; do sleep 0.05; done`,
    ]);
    const grandchild = Number(readFileSync(pidFile, 'utf8').trim());

    expect(result.exitCode).toBe(0);
    await vi.waitFor(
      () => {
        expect(isAlive(grandchild)).toBe(false);
      },
      {timeout: 2000}
    );
  }, 20_000);

  test('a step that floods past the output cap is stopped and fails', async () => {
    const started = Date.now();
    const result = await realEffects.runAsync(
      'bash',
      ['-c', `head -c ${MAX_GIT_BUFFER_BYTES + 1} /dev/zero; exec sleep 30`],
      {}
    );

    expect(Date.now() - started).toBeLessThan(SETTLE_BOUND_MILLISECONDS);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.length).toBeLessThanOrEqual(MAX_GIT_BUFFER_BYTES);
    expect(result.stderr).toContain('output passed');
  }, 20_000);

  test('the step reads the input on its stdin', async () => {
    const result = await realEffects.runAsync('cat', [], {input: 'in'});

    expect(result.stdout).toBe('in');
  });
});
