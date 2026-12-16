import {describe, expect, test} from 'vitest';
import {spawn} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {runBounded} from '../bounded-run.js';
import {realEffects} from '../effects.js';
import {fakeEffects} from './fake-effects.js';

/** The stderr of one real run of the bounded-run wrapper `args` invokes. */
const stderrOf = async (args: readonly string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn('bash', args, {stdio: ['ignore', 'ignore', 'pipe']});
    let stderr = '';

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', () => resolve(stderr));
  });

describe('runBounded', () => {
  test('a run past its deadline exits 124 and says so on stderr', () => {
    const result = runBounded({effects: realEffects, root: tmpdir()}, 1, [
      'sleep',
      '10',
    ]);

    expect(result.exitCode).toBe(124);
    expect(result.stderr.trim()).toBe('timed out after 1s');
  });

  test("a quick command returns at once, its stderr intact, with nothing left holding the caller's pipe", () => {
    const context = {effects: realEffects, root: tmpdir()};
    // A job left holding a copy of the stderr pipe keeps the synchronous
    // caller waiting until that job ends: the watcher's deadline sleep, the
    // whole bound. Which job wins the fork is a race an instant command
    // often loses, so several runs, each checked as it returns so a held pipe
    // costs one bound, not one per run. The limit sits a second under the
    // bound, so only a held pipe crosses it, not a run slowed by load.
    const bound = 5;

    for (let run = 0; run < 20; run += 1) {
      const started = Date.now();

      runBounded(context, bound, ['true']);

      expect(Date.now() - started).toBeLessThan((bound - 1) * 1000);
    }

    expect(
      runBounded(context, bound, ['bash', '-c', 'echo own >&2']).stderr
    ).toBe('own\n');
  }, 30_000);

  test('a run inside its deadline keeps its own exit status however far the shell second counter reads', () => {
    // bash seeds `$SECONDS` from the environment, which stands in for a
    // command that finishes just inside its bound across second boundaries.
    const result = runBounded({effects: realEffects, root: tmpdir()}, 5, {
      argv: ['false'],
      env: {...process.env, SECONDS: '100'},
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
  });

  test('a command that exited before the deadline is no timeout while it waits to be reaped', () => {
    // The command stops the wrapper, so it stays unreaped, with a grandchild
    // left in its group, when the watcher wakes. TERM is ignored before the
    // fork so the grandchild never has an untrapped moment, and the pause
    // before STOP lets the wrapper fork its watcher first. The grandchild
    // resumes the wrapper; the backstop, in a group of its own (`set -m`) that
    // the watcher cannot kill, keeps a lost resume from hanging this
    // synchronous run past any vitest timeout.
    const result = runBounded({effects: realEffects, root: tmpdir()}, 3, [
      'bash',
      '-c',
      [
        "trap '' TERM",
        'set -m',
        '(sleep 15; kill -CONT $PPID) >/dev/null 2>&1 &',
        'set +m',
        '(sleep 6; kill -CONT $PPID) >/dev/null 2>&1 &',
        'sleep 1',
        'kill -STOP $PPID',
      ].join('\n'),
    ]);

    expect(result.exitCode).toBe(0);
    // Not an empty stderr: bash's job control can warn there on its own.
    expect(result.stderr).not.toContain('timed out');
  }, 20_000);

  test('a grandchild left holding stdout does not hold the run past the bound', () => {
    // The bound is seconds wide against milliseconds of work, for a loaded CI
    // runner; the failure it catches is the grandchild's 30-second hang.
    const started = Date.now();
    const result = runBounded({effects: realEffects, root: tmpdir()}, 60, [
      'bash',
      '-c',
      '(sleep 30) & echo done',
    ]);

    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('done\n');
  }, 40_000);

  test('a command runs when mktemp fails', () => {
    const stubs = mkdtempSync(path.join(tmpdir(), 'bounded-run-'));

    writeFileSync(path.join(stubs, 'mktemp'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755,
    });

    const result = runBounded({effects: realEffects, root: tmpdir()}, 5, {
      argv: ['echo', 'ran'],
      env: {...process.env, PATH: `${stubs}:${process.env.PATH ?? ''}`},
    });

    rmSync(stubs, {force: true, recursive: true});

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('ran\n');
  });

  test('the bounded child reads the input on its stdin', () => {
    const result = runBounded({effects: realEffects, root: tmpdir()}, 5, {
      argv: ['cat'],
      input: 'scrubbed text',
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('scrubbed text');
  });

  test('takes the environment only from the command, never from the context', () => {
    const effects = fakeEffects();
    const context = {effects, env: {LEAKED: '1'}, root: '/tree'};

    runBounded(context, 5, ['true']);
    runBounded(context, 5, {argv: ['true'], env: {CHOSEN: '1'}, input: 'in'});

    expect(effects.runs.map((run) => run.options?.env)).toEqual([
      undefined,
      {CHOSEN: '1'},
    ]);
    expect(effects.runs[1]?.options?.input).toBe('in');
  });

  test("bash's own job-control warnings never reach the command's stderr", async () => {
    // A grandchild that ignores TERM outlives its command, so the cleanup
    // loop forks its `sleep` several times. Whether bash or the fork sets the
    // fork's process group first is a race, lost only now and then, so many
    // runs at once: each loses it rarely, a batch reliably.
    const effects = fakeEffects();

    runBounded({effects, root: tmpdir()}, 30, [
      'bash',
      '-c',
      "trap '' TERM; (trap '' TERM; sleep 5) & exit 0",
    ]);

    const wrapperArgs = effects.runs[0]?.args ?? [];
    const stderrs = await Promise.all(
      Array.from({length: 100}, async () => stderrOf(wrapperArgs))
    );

    expect(stderrs.filter((stderr) => stderr.includes('setpgid'))).toEqual([]);
  }, 60_000);
});
