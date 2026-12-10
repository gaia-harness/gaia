import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import type {ChildProcess} from 'node:child_process';
import {execFileSync, spawn} from 'node:child_process';
import {chmodSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  assertNotOk,
  assertOk,
  setupSandbox,
} from '../setup/__tests__/sandbox.js';
import type {Sandbox} from '../setup/__tests__/sandbox.js';
import {defaultRunner, run, runGhAsync, runGit} from './run-process.js';

// Every export still calls through; `spawn` is watched so a test can read the
// child `runGhAsync` started.
vi.mock(import('node:child_process'), {spy: true});

describe('runGhAsync wrapper', () => {
  let sandbox: Sandbox;
  let restore: (() => void) | undefined;

  beforeEach(() => {
    sandbox = setupSandbox('gaia-setup-gh-');
  });

  afterEach(() => {
    restore?.();
    restore = undefined;
    sandbox.cleanup();
  });

  test('spawns gh and resolves stdout on exit code 0', async () => {
    const handle = sandbox.installGhShim({
      exitCode: 0,
      stdoutQueue: ['hello world\n'],
    });
    restore = handle.restore;

    const result = await runGhAsync({args: ['version']});
    expect(result.ok).toBe(true);
    assertOk(result);

    expect(result.stdout).toBe('hello world\n');
  });

  test('returns ok: false with stderr on non-zero exit', async () => {
    const handle = sandbox.installGhShim({exitCode: 7});
    restore = handle.restore;

    const result = await runGhAsync({args: ['version']});
    expect(result.ok).toBe(false);
    assertNotOk(result);

    expect(result.exitCode).toBe(7);
  });

  // The backstop and timeout sit far above a loaded run and far below the
  // shim's 30 s sleep, so a deadline that never fires still fails.
  test(
    'a gh that never exits settles as timed out once timeoutMs elapses, and is killed',
    {timeout: 20_000},
    async () => {
      const pidFile = path.join(sandbox.root, 'gh.pid');
      const shimPath = path.join(sandbox.binDir, 'gh');

      writeFileSync(
        shimPath,
        `#!/bin/sh\n[ -n "$GH_SHIM_WARMUP" ] && exit 0\necho $$ > '${pidFile}'\nexec sleep 30\n`,
        'utf8'
      );
      chmodSync(shimPath, 0o755);

      // The first exec of a freshly written executable can stall past the 200ms
      // budget on macOS, killing the shim before it records its pid. Pay that
      // cost here, outside the timed call.
      execFileSync(shimPath, {env: {...process.env, GH_SHIM_WARMUP: '1'}});

      const started = Date.now();
      const result = await runGhAsync({
        args: ['api', 'repos/acme/widgets'],
        env: {
          ...process.env,
          PATH: `${sandbox.binDir}:${process.env.PATH ?? ''}`,
        },
        timeoutMs: 200,
      });

      expect(Date.now() - started).toBeLessThan(10_000);
      expect(result).toStrictEqual({
        exitCode: -1,
        ok: false,
        stderr: '',
        timedOut: true,
      });

      // The child's own exit signal is what proves the kill: the pid file below
      // can still be empty when a child that was never killed is slow to write.
      const child = vi.mocked(spawn).mock.results.at(-1)?.value as ChildProcess;

      await vi.waitFor(
        () => {
          expect(child.signalCode).toBe('SIGKILL');
        },
        {interval: 20, timeout: 5000}
      );

      // Under load the deadline can kill the shim before it writes its pid, or
      // after `>` creates the file but before `echo` fills it. A shim that was
      // never killed writes its pid within this wait, so a file still empty at
      // its end means the kill came first.
      const readPid = (): number | undefined => {
        try {
          const pid = Number.parseInt(readFileSync(pidFile, 'utf8'), 10);

          return Number.isNaN(pid) ? undefined : pid;
        } catch {
          return undefined;
        }
      };
      const pid = await vi
        .waitFor(
          () => {
            const recorded = readPid();

            if (recorded === undefined) throw new Error('no pid recorded yet');

            return recorded;
          },
          {interval: 20, timeout: 1000}
        )
        .catch(() => undefined);

      const isGone = (): boolean => {
        if (pid === undefined) return true;

        try {
          process.kill(pid, 0);

          return false;
        } catch (error) {
          return (error as NodeJS.ErrnoException).code === 'ESRCH';
        }
      };

      // A killed child can linger as a zombie until Node reaps it, and a signal
      // probe still reaches a zombie, so poll until the process is gone.
      await vi.waitFor(
        () => {
          expect(isGone()).toBe(true);
        },
        {interval: 20, timeout: 1000}
      );
    }
  );
});

describe('runGit', () => {
  test('returns stdout and exit code 0 on success', () => {
    const result = runGit(['--version']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^git version/u);
  });

  test('returns a non-zero exit code and stderr instead of throwing', () => {
    const result = runGit(['definitely-not-a-git-subcommand']);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).not.toBe('');
  });
});

describe('run', () => {
  test('a child past timeoutSeconds is stopped and reports exit 124 with the deadline', () => {
    const result = run('sleep', ['10'], {timeoutSeconds: 1});

    expect(result.exitCode).toBe(124);
    expect(result.stderr).toBe('timed out after 1s');
  });
});

describe('defaultRunner', () => {
  // Asserted against a child that writes past Node's 1 MiB spawnSync default
  // rather than against the constant, so the test fails if the bound is
  // removed by any means.
  test('reads child stdout past the 1 MiB spawnSync default', () => {
    const size = 2 * 1024 * 1024;

    const result = defaultRunner(
      process.execPath,
      ['-e', `process.stdout.write('x'.repeat(${size}))`],
      {cwd: process.cwd()}
    );

    expect(result.error).toBeUndefined();
    expect(result.stdout).toHaveLength(size);
  });
});
