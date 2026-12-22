import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {existsSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {
  answerFile,
  calibrate,
  calibrationPath,
  callsOf,
  idsOnPage,
  judge,
  lineOf,
  openWorld,
  setUpCalibration,
  weekCountedFrom,
} from './calibrate-fixture.js';
import {commitToMain, removeRepo, world, write} from './sweep-fixture.js';
import type {Claim} from './types.js';

// Each test runs all four cases over real repositories.
vi.setConfig({testTimeout: 30_000});

beforeEach(setUpCalibration);

afterEach(removeRepo);

describe("a second check of today's main", () => {
  test('asks nothing about the other text, and keeps the first one whole', async () => {
    await calibrate(openWorld());

    const before = readFileSync(calibrationPath('4/events.jsonl'), 'utf8');
    const opened = openWorld();

    write('wiki/concepts/New.md', ['# New']);

    const commit = commitToMain();

    await expect(calibrate(opened, 'calibrate --again-main')).resolves.toBe(0);

    const trees = new Set(opened.calls.map(({root}) => root));

    expect([...trees]).toStrictEqual([calibrationPath('4/tree')]);
    expect(
      JSON.parse(readFileSync(calibrationPath('4/run.json'), 'utf8'))
    ).toMatchObject({commit});
    expect(readFileSync(calibrationPath('4-1/events.jsonl'), 'utf8')).toBe(
      before
    );
    expect(existsSync(calibrationPath('4-1/report.md'))).toBe(true);
    expect(lineOf('known false today')).toContain('PASS');
    // The plan's usage still counts what the first one cost.
    expect(weekCountedFrom('4')).toBeCloseTo(
      -0.1 * callsOf(['1', '2', '3', '4-1'])
    );
  });

  test('that was cut off while moving the first one is finished by the next call', async () => {
    await calibrate(openWorld());

    let moves = 0;
    const cutOff = world({
      onRun: (command) => {
        if (command !== 'mv') return undefined;

        moves += 1;

        return moves === 2 ?
            {exitCode: 1, stderr: 'cut off', stdout: ''}
          : undefined;
      },
    });

    await expect(calibrate(cutOff, 'calibrate --again-main')).resolves.toBe(2);

    // The answers are to the check being moved, so nothing is paid for them.
    const answering = openWorld();

    await expect(calibrate(answering, 'calibrate --answers x')).resolves.toBe(
      2
    );
    expect(answering.calls).toHaveLength(0);
    await expect(calibrate(openWorld(), 'calibrate')).resolves.toBe(0);

    expect(existsSync(calibrationPath('4-1/report.md'))).toBe(true);
    expect(existsSync(calibrationPath('4-1/page.html'))).toBe(true);
    expect(existsSync(calibrationPath('4-2'))).toBe(false);
    expect(weekCountedFrom('4')).toBeCloseTo(
      -0.1 * callsOf(['1', '2', '3', '4-1'])
    );
  });

  test('moves nothing when git will not remove the tree of the first one, which can go on', async () => {
    await calibrate(openWorld());
    writeFileSync(calibrationPath('4/tree/stray.txt'), 'x');

    await expect(
      calibrate(openWorld(), 'calibrate --again-main')
    ).resolves.toBe(2);
    expect(existsSync(calibrationPath('4-1'))).toBe(false);
    await expect(calibrate(openWorld(), 'calibrate')).resolves.toBe(0);
  });

  test('leaves what the other text still owes to a call without the flag', async () => {
    const owed = calibrationPath('2/tree');

    await calibrate(
      openWorld({
        judge: (rows: readonly Claim[], tree: string) =>
          (
            tree === owed &&
            rows.some(({claim}) => claim === 'Fact 1 is wrong.')
          ) ?
            new Error('boom')
          : judge(rows),
      })
    );

    const again = openWorld();

    await expect(calibrate(again, 'calibrate --again-main')).resolves.toBe(0);
    expect([...new Set(again.calls.map(({root}) => root))]).toStrictEqual([
      calibrationPath('4/tree'),
    ]);

    const next = openWorld();

    await expect(calibrate(next, 'calibrate')).resolves.toBe(0);
    expect(next.calls.map(({root}) => root)).toContain(owed);
  });

  test('that was cut off is finished by a call without the flag, which asks what the other text owes', async () => {
    const owed = calibrationPath('2/tree');

    await calibrate(
      openWorld({
        judge: (rows: readonly Claim[], tree: string) =>
          (
            tree === owed &&
            rows.some(({claim}) => claim === 'Fact 1 is wrong.')
          ) ?
            new Error('boom')
          : judge(rows),
      })
    );

    const cutOff = world({
      onRun: (command) =>
        command === 'mv' ?
          {exitCode: 1, stderr: 'cut off', stdout: ''}
        : undefined,
    });

    await expect(calibrate(cutOff, 'calibrate --again-main')).resolves.toBe(2);

    const next = openWorld();

    await expect(calibrate(next, 'calibrate')).resolves.toBe(0);
    expect(next.calls.map(({root}) => root)).toContain(owed);
  });

  test('takes no answers copied from the page of the first one, before or after its own', async () => {
    await calibrate(openWorld());

    const stale = answerFile(idsOnPage().map((id) => `${id} keep`));

    // Stops early, with the first one moved and no page yet.
    await expect(
      calibrate(openWorld({}, 30), 'calibrate --again-main')
    ).resolves.toBe(3);

    const early = openWorld();

    await expect(
      calibrate(early, `calibrate --answers ${stale}`)
    ).resolves.toBe(2);
    expect(early.calls).toHaveLength(0);

    await expect(calibrate(openWorld(), 'calibrate --cap 99')).resolves.toBe(0);

    const late = openWorld();

    await expect(calibrate(late, `calibrate --answers ${stale}`)).resolves.toBe(
      2
    );
    expect(late.calls).toHaveLength(0);
    expect(existsSync(calibrationPath('marks.json'))).toBe(false);
  });

  test('takes no answers to a check whose folder was renamed, on the same commit', async () => {
    await calibrate(openWorld());

    const stale = answerFile(idsOnPage().map((id) => `${id} keep`));

    renameSync(calibrationPath(), `${calibrationPath()}-old`);
    await expect(calibrate(openWorld())).resolves.toBe(0);

    const late = openWorld();

    await expect(calibrate(late, `calibrate --answers ${stale}`)).resolves.toBe(
      2
    );
    expect(late.calls).toHaveLength(0);
    expect(existsSync(calibrationPath('marks.json'))).toBe(false);
  });

  test('is not started over while one is unfinished, or with answers to the last one', async () => {
    await calibrate(openWorld());

    await expect(
      calibrate(openWorld(), 'calibrate --again-main --answers x')
    ).resolves.toBe(2);

    // Costs so much that it stops early.
    await expect(
      calibrate(openWorld({}, 30), 'calibrate --again-main')
    ).resolves.toBe(3);
    await expect(
      calibrate(openWorld(), 'calibrate --again-main')
    ).resolves.toBe(2);
    expect(existsSync(calibrationPath('4-2'))).toBe(false);
    await expect(calibrate(openWorld(), 'calibrate --cap 99')).resolves.toBe(0);
  });
});
