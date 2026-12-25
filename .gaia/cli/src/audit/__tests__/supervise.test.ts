import {describe, expect, test} from 'vitest';
import {
  DEADLINE_EXIT_CODE,
  killLiveChildren,
  superviseChild,
} from '../supervise.js';
import {fakeEffects, flushMacrotask, ok, pendingChild} from './fake-effects.js';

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

  test('a stopped child waits for the groups its commands lead and reports one still running', async () => {
    // 505 is the child, 600 a command's shell, 601 that shell's own child.
    const effects = fakeEffects({
      onRun: ({command}) =>
        command === 'ps' ?
          ok(' 505 1 505\n 601 600 600\n 600 505 600\n 700 1 700\n')
        : undefined,
    });
    const child = pendingChild(505);
    const looked: number[] = [];
    const survivors = new Set<number>();

    effects.isGroupAlive = (group) => {
      looked.push(group);

      return group === 600;
    };
    const running = superviseChild(
      {children: new Set(), effects, survivors},
      () => child,
      1
    );

    effects.advance(1000);
    child.finish(null);

    for (let poll = 0; poll < 100; poll += 1) {
      await flushMacrotask();
      effects.advance(100);
    }

    await expect(running).resolves.toBe(DEADLINE_EXIT_CODE);
    expect([...survivors]).toEqual([505]);
    expect(looked).not.toContain(700);
    expect(effects.signals.map(({pid}) => pid)).not.toContain(600);
  });

  test('a child that dies by itself reports a command it left running', async () => {
    // 506 is the child and 600 a command's shell, listed while the child lives.
    const effects = fakeEffects({
      onRun: ({command}) =>
        command === 'ps' ? ok(' 506 1 506\n 600 506 600\n') : undefined,
    });
    const child = pendingChild(506);
    const survivors = new Set<number>();

    effects.isGroupAlive = (group) => group === 600;

    const running = superviseChild(
      {
        children: new Set(),
        effects,
        silence: {onStop: () => {}, seconds: 720, written: () => 0},
        survivors,
      },
      () => child,
      900
    );

    effects.advance(15_000);
    child.finish(1);

    for (let poll = 0; poll < 100; poll += 1) {
      await flushMacrotask();
      effects.advance(100);
    }

    await expect(running).resolves.toBe(1);
    expect([...survivors]).toEqual([506]);
    expect(effects.signals).toEqual([]);
  });

  test('a stopped child reports a re-parented process that carries its marker, but not a session hook', async () => {
    // 900 is a watcher whose shell already exited; 950 is a hook's flush.
    let marker = '';
    const effects = fakeEffects({
      onRun: ({args}) =>
        args.includes('axeww') ?
          ok(
            ` 900 node vitest --watch ${marker} HOME=/h\n` +
              ` 950 bash /m/.gaia/scripts/usage-flush.sh ${marker}\n` +
              ` 960 node other ${marker}0\n`
          )
        : undefined,
    });
    const child = pendingChild(507);
    const survivors = new Set<number>();
    const looked = new Set<number>();

    effects.isGroupAlive = (group) => {
      looked.add(group);

      return group === 900;
    };
    const running = superviseChild(
      {children: new Set(), effects, survivors},
      (callEnvironment) => {
        marker = `GAIA_AUDIT_CALL=${callEnvironment.GAIA_AUDIT_CALL}`;

        return child;
      },
      1
    );

    effects.advance(1000);
    child.finish(null);

    for (let poll = 0; poll < 100; poll += 1) {
      await flushMacrotask();
      effects.advance(100);
    }

    await expect(running).resolves.toBe(DEADLINE_EXIT_CODE);
    expect([...survivors]).toEqual([507]);
    expect(looked).not.toContain(950);
    expect(looked).not.toContain(960);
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
    await flushMacrotask();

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
