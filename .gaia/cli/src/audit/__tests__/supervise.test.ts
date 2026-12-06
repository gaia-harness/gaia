import {describe, expect, test} from 'vitest';
import {
  DEADLINE_EXIT_CODE,
  killLiveChildren,
  superviseChild,
} from '../supervise.js';
import {fakeEffects, pendingChild} from './fake-effects.js';

const flush = async (): Promise<void> => {
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
};

describe('superviseChild', () => {
  test('a child that exits before its deadline reports its own code and is never signalled', async () => {
    const effects = fakeEffects();
    const children = new Set<number>();
    const child = pendingChild(501);
    const running = superviseChild({children, effects}, () => child, 10);

    expect(children.has(501)).toBe(true);
    child.finish(3);

    await expect(running).resolves.toBe(3);
    effects.advance(60_000);
    expect(effects.signals).toEqual([]);
    expect(children.size).toBe(0);
  });

  test('at the deadline only the child group gets TERM, then KILL after the grace, and the call reports 124', async () => {
    const effects = fakeEffects();
    const children = new Set<number>([777]);
    const child = pendingChild(502);
    const running = superviseChild({children, effects}, () => child, 10);

    effects.advance(9999);
    expect(effects.signals).toEqual([]);
    effects.advance(1);
    expect(effects.signals).toEqual([{pid: 502, signal: 'SIGTERM'}]);
    effects.advance(4999);
    expect(effects.signals).toHaveLength(1);
    effects.advance(1);
    expect(effects.signals).toEqual([
      {pid: 502, signal: 'SIGTERM'},
      {pid: 502, signal: 'SIGKILL'},
    ]);
    child.finish(null);

    await expect(running).resolves.toBe(DEADLINE_EXIT_CODE);
    expect([...children]).toEqual([777]);
  });

  test('a child that exits on TERM within the grace is not killed', async () => {
    const effects = fakeEffects();
    const child = pendingChild(503);
    const running = superviseChild(
      {children: new Set(), effects},
      () => child,
      1
    );

    effects.advance(1000);
    child.finish(143);
    await running;
    effects.advance(10_000);

    expect(effects.signals).toEqual([{pid: 503, signal: 'SIGTERM'}]);
    await expect(running).resolves.toBe(DEADLINE_EXIT_CODE);
  });

  test('a child with no exit code reports 1', async () => {
    const effects = fakeEffects();
    const child = pendingChild(504);
    const running = superviseChild(
      {children: new Set(), effects},
      () => child,
      10
    );

    child.finish(null);
    await flush();

    await expect(running).resolves.toBe(1);
  });
});

test('killLiveChildren signals each live group and nothing else', () => {
  const effects = fakeEffects();

  killLiveChildren({children: new Set([11, 12]), effects}, 'SIGKILL');

  expect(effects.signals).toEqual([
    {pid: 11, signal: 'SIGKILL'},
    {pid: 12, signal: 'SIGKILL'},
  ]);
});
