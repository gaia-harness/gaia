import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {runBoundedAsync} from '../gate.js';
import type {AuditFlow} from '../index.js';
import {runAudit} from '../index.js';
import {argvOf, pendingChild} from './fake-effects.js';
import {
  callSpec,
  captureOutput,
  OPTIONS,
  passingEffects,
  recordOf,
} from './index-harness.js';

captureOutput();

describe('runAudit', () => {
  test('a signal to the driver kills every live child group and interrupts', async () => {
    const effects = passingEffects();

    const flow: AuditFlow = async (session) => {
      session.model.children.add(321);
      effects.raise('SIGTERM');
      await new Promise(() => {});
    };

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(4);
    expect(effects.signals).toEqual([{pid: 321, signal: 'SIGKILL'}]);
    expect(recordOf(effects)).toMatchObject({
      reason: 'the driver received SIGTERM',
      verdict: 'interrupted',
    });
  });

  test('a signal during a long step kills its group, the step settles, and no further step spawns', async () => {
    const effects = passingEffects(undefined, () => 'pending');
    const seen: {liveWhileRunning?: number[]; outcome?: unknown} = {};

    const flow: AuditFlow = async (session) => {
      const context = {effects: session.effects, root: OPTIONS.root};
      const step = runBoundedAsync(context, 900, ['pnpm', 'lint']);

      seen.liveWhileRunning = [...session.model.children];
      effects.raise('SIGINT');
      seen.outcome = await step.catch((error: unknown) => error);
      await runBoundedAsync(context, 900, ['pnpm', 'build']);
    };

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(4);
    expect(seen.liveWhileRunning).toEqual([9000]);
    expect(effects.signals).toEqual([{pid: 9000, signal: 'SIGKILL'}]);
    expect(seen.outcome).toBeInstanceOf(AuditStop);
    expect(effects.liveRuns).toEqual([]);
    expect(
      effects.runs.filter((run) => run.isAsync).map((run) => argvOf(run))
    ).toEqual([['pnpm', 'lint']]);
  });

  test('after a signal the flow can spawn no further call, and the killed call still joins the record', async () => {
    let finishChild: (() => void) | undefined;
    const effects = passingEffects();
    const recordSpawn = effects.spawnDetached;

    effects.spawnDetached = (spec) => {
      recordSpawn(spec);

      return {
        exited: new Promise((resolve) => {
          finishChild = () => resolve({code: 137, signal: null});
        }),
        pid: 777,
      };
    };

    const flow: AuditFlow = async (session) => {
      const first = session.call(callSpec('first'));

      effects.raise('SIGINT');
      finishChild?.();
      await first.catch(() => {});
      await session.call(callSpec('second'));
    };

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(4);
    expect(effects.spawned).toHaveLength(1);
    expect(
      [...effects.files.values()].some((text) => text.includes(' calls=1 '))
    ).toBe(true);
  });

  test('a flow that stops while a sibling call still runs kills that child before publishing', async () => {
    const effects = passingEffects();
    const recordSpawn = effects.spawnDetached;
    const recordKill = effects.killGroup;
    const children = [pendingChild(501), pendingChild(502)];
    let published = false;

    effects.spawnDetached = (spec) => {
      recordSpawn(spec);

      // The one that exits by itself printed its result.
      if (effects.spawned.length === 2) {
        effects.files.set(spec.stdoutFile, JSON.stringify({result: 'done'}));
      }

      return children[effects.spawned.length - 1] ?? pendingChild(0);
    };

    effects.killGroup = (pid, signal) => {
      recordKill(pid, signal);
      expect(published).toBe(false);
      children.find((child) => child.pid === pid)?.finish(137);
    };

    const flow: AuditFlow = async (session) => {
      const slow = session.call(callSpec('slow'));
      const quick = session.call(callSpec('quick'));

      children[1]?.finish(0);
      await quick;
      // The killed call returns after the flow ended, so it rejects; the
      // driver never awaits a call the flow abandoned.
      slow.catch(() => {});

      throw new AuditStop('parked', 'a finding stands');
    };

    const exitCode = await runAudit(effects, OPTIONS, flow);

    published = true;
    expect(exitCode).toBe(3);
    expect(effects.signals).toEqual([{pid: 501, signal: 'SIGKILL'}]);
    expect(recordOf(effects)).toMatchObject({
      reason: 'a finding stands',
      verdict: 'parked',
    });
    expect(
      [...effects.files.values()].some((text) => text.includes(' calls=2 '))
    ).toBe(true);
  });
});
