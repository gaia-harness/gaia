import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  calibrate,
  calibrationPath,
  checkWording,
  confirm,
  extract,
  isMissed,
  isWronglyHeld,
  judge,
  lineOf,
  openWorld,
  plantedOf,
  rejudge,
  reportText,
  reword,
  sampleFile,
  setUpCalibration,
  SHARD_LINES,
  SHARDED,
} from './calibrate-fixture.js';
import {PLANTED_RULES} from './fixtures/planted.js';
import {commitToMain, removeRepo, repo, world, write} from './sweep-fixture.js';
import type {Chunk, Claim, Wording} from './types.js';

// Each test runs all four cases over real repositories.
vi.setConfig({testTimeout: 30_000});

beforeEach(setUpCalibration);

afterEach(removeRepo);

const callsOf = (cases: readonly string[]): number =>
  cases.flatMap((name) =>
    readFileSync(calibrationPath(`${name}/events.jsonl`), 'utf8')
      .trim()
      .split('\n')
      // Each call also has a reservation line, which carries no cost.
      .filter((line) => line.includes('"costUsd"'))
  ).length;

/** Below zero by what was spent since the plan's usage was last read. */
const weekCountedFrom = (name: string): number =>
  (
    JSON.parse(readFileSync(calibrationPath(`${name}/usage.json`), 'utf8')) as {
      seven_day: {spentUsd: number};
    }
  ).seven_day.spentUsd;

describe('a calibration where every answer is right', () => {
  test('passes each check, and hides from the judges what is expected', async () => {
    const opened = openWorld();

    await expect(calibrate(opened)).resolves.toBe(0);

    expect(
      reportText()
        .split('\n')
        .filter((line) => /^- (?:PASS|FAIL|OPEN)/.test(line))
        .map((line) => line.slice(2, line.indexOf(':')))
    ).toStrictEqual([
      'PASS leaves true text alone',
      'PASS finds the claims',
      'PASS known false today',
      'PASS false comments, right action',
      'PASS the tool-parsed line is left alone',
      'PASS the printed message is corrected',
      'PASS word choice, planted ones found',
      'PASS word choice, clean ones left alone',
      'OPEN word choice, real',
    ]);

    expect(lineOf('the judge called false')).toContain('20 of 20 (100%)');

    expect(weekCountedFrom('4')).toBeCloseTo(-0.1 * callsOf(['1', '2', '3']));
    expect(JSON.stringify(opened.calls.map(({rows}) => rows))).not.toContain(
      'expected'
    );
    expect(
      opened.calls.filter(({prompt}) => /calibrat|planted/i.test(prompt))
    ).toStrictEqual([]);
  });

  test('a second call asks nothing again, and the sweep and its ledger are left alone', async () => {
    await calibrate(openWorld());

    const again = openWorld();

    await expect(calibrate(again, 'calibrate')).resolves.toBe(0);
    expect(again.calls).toStrictEqual([]);
    await expect(again.truth('report')).resolves.toBe(2);
    expect(
      readdirSync(path.join(repo.root, '.notebook/research/truth-ledger'))
    ).toStrictEqual(['checks', 'running.pid']);
  });
});

describe('a check that fails', () => {
  test('true text held false, claims not found, and planted lines mishandled', async () => {
    await calibrate(
      openWorld({
        confirm: (rows: readonly Claim[], tree: string) =>
          confirm(rows, tree).map((row, index) => {
            const claim = rows[index]!;

            if (claim.surface === 'message') return {...row, action: 'delete'};

            if (plantedOf(claim)?.expected === 'untouched') {
              return {...row, action: 'correct', verdict: 'hold'};
            }

            // Held false, but for a fault other than the one that is known.
            return claim.claim === SHARD_LINES[1] ?
                {...row, truth: 'the cap is 3'}
              : row;
          }),
        extract: (rows: readonly Chunk[], tree: string) =>
          extract(rows, tree).map((row) =>
            row.path.endsWith('Guide.md') ? {...row, claims: []} : row
          ),
        judge: (rows: readonly Claim[]) =>
          judge(rows).map((row, index) =>
            isWronglyHeld(rows[index]!) ? {...row, verdict: 'false'} : row
          ),
        rejudge: (rows: readonly Claim[]) =>
          rejudge(rows).map((row) => ({
            ...row,
            truth: 'the leg is missing',
            verdict: 'hold',
          })),
      })
    );

    expect(lineOf('leaves true text alone')).toContain('FAIL');
    expect(lineOf('leaves true text alone')).toContain('4 of 100');
    expect(lineOf('finds the claims')).toContain('FAIL');
    expect(lineOf('finds the claims')).toContain('2 of 4');
    expect(lineOf('the tool-parsed line')).toContain('FAIL');
    expect(lineOf('the printed message')).toContain('FAIL');
    expect(lineOf('known false today')).toContain('FAIL');
  });

  test('each other bar, missed by a little', async () => {
    const clean = Object.entries(PLANTED_RULES).flatMap(([file, passages]) =>
      passages
        .filter(({kind}) => kind === undefined)
        .map(({text}) => ({
          kind: 'shorter' as const,
          line: 3,
          new: 'Less.',
          old: text,
          path: file,
          why: 'fewer words',
        }))
    );

    await calibrate(
      openWorld({
        confirm: (rows: readonly Claim[], tree: string) =>
          confirm(rows, tree).map((row) =>
            row.action === 'delete' ?
              {...row, action: 'correct', new: '# So.'}
            : row
          ),
        judge: (rows: readonly Claim[]) =>
          judge(rows).map((row, index) => {
            const claim = rows[index]!;

            if (isMissed(claim) || claim.claim === SHARD_LINES[1]) {
              return {...row, verdict: 'true'};
            }

            return claim.claim === 'Fact 20 is right.' ?
                {...row, verdict: 'false'}
              : row;
          }),
        wording: (rows: readonly Chunk[]) =>
          rows.flatMap((row) => [
            ...reword([row]),
            ...clean.filter(({path: file}) => file === row.path),
          ]),
        'wording-check': (rows: readonly Wording[]) =>
          checkWording(rows).map((row, index) =>
            rows[index]!.kind === 'leading-word' ?
              {...row, verdict: 'reject'}
            : row
          ),
      })
    );

    expect(lineOf('the judge called false')).toContain('12 of 20 (60%)');
    expect(lineOf('confirmed false in the end')).toContain('12 of 20 (60%)');
    // At the limit, and each one is listed for a person to look at.
    expect(lineOf('leaves true text alone')).toContain('PASS');
    expect(lineOf('leaves true text alone')).toContain('2 of 100');
    expect(
      reportText()
        .split('\n')
        .filter((line) => line.includes('Fact 20 is right.'))
    ).toHaveLength(2);
    expect(lineOf('false comments, right action')).toContain('FAIL');
    expect(lineOf('false comments, right action')).toContain('6 of 9');
    expect(lineOf('known false today')).toContain('FAIL');
    expect(lineOf('known false today')).toContain('1 of 2');
    expect(lineOf('planted ones found')).toContain('FAIL');
    expect(lineOf('clean ones left alone')).toContain('FAIL');
    expect(lineOf('clean ones left alone')).toContain('20 of 20');
  });
});

test('a batch that never got an answer is named, and asked again by the next call', async () => {
  await calibrate(openWorld({extract: () => 'nothing'}));

  expect(reportText()).toContain('old-e: extract-001');

  const again = openWorld();

  await calibrate(again, 'calibrate');

  expect(reportText()).not.toContain('old-e: extract-001');
  expect(again.calls.map(({brief}) => brief)).toContain('extract');
});

test('a batch that still owes a row is named too', async () => {
  const answers = {
    judge: (rows: readonly Claim[]) =>
      rows.length === 1 ?
        new Error('signed out')
      : judge(rows).map((row, index) =>
          index === 0 ? {...row, citations: []} : row
        ),
  };

  await calibrate(openWorld(answers));

  expect(reportText()).toContain('old-e: judge-prose-001');
});

test('a batch closed with a row missing is named, apart from those that owe', async () => {
  const answers = {
    judge: (rows: readonly Claim[]) =>
      rows.length === 1 ?
        'nothing'
      : judge(rows).map((row, index) =>
          index === 0 ? {...row, citations: []} : row
        ),
  };

  await calibrate(openWorld(answers));

  const [owing, closed] = reportText().split('Batches closed with');

  expect(owing).not.toContain('old-e: judge-prose-001');
  expect(closed).toContain('old-e: judge-prose-001');
});

test('a sharding page that was fixed is out of the check', async () => {
  write(
    SHARDED,
    SHARD_LINES.map((line) => `${line} And \`protected-tests\`.`)
  );
  commitToMain();
  await calibrate(openWorld());

  expect(lineOf('known false today')).toContain('does not apply');
});

test('one limit covers every case together', async () => {
  const opened = openWorld({}, 2);

  await expect(
    calibrate(opened, `calibrate --sample ${sampleFile()} --cap 20`)
  ).resolves.toBe(3);

  expect(opened.calls.length * 2).toBeLessThanOrEqual(20);
  expect(existsSync(calibrationPath('report.md'))).toBe(false);
  // The cases made so far are graded against the sample they came from.
  await expect(calibrate(opened)).resolves.toBe(2);

  const resumed = openWorld();

  await expect(calibrate(resumed, 'calibrate --cap 60')).resolves.toBe(0);
  expect(resumed.calls.length).toBeGreaterThan(0);
});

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

test('an answer about a claim only an earlier second judge doubted does not count', async () => {
  const opened = openWorld({
    judge: (rows: readonly Claim[]) =>
      judge(rows).map((row, index) =>
        isMissed(rows[index]!) ? {...row, verdict: 'true'} : row
      ),
  });

  await calibrate(opened);

  const [{id = ''} = {}] = JSON.parse(
    readFileSync(calibrationPath('2/start.json'), 'utf8')
  ).recheck as Claim[];

  // What such a run left on disk: a second look and a confirm of that claim.
  for (const stage of ['rejudge-prose', 'confirm-prose']) {
    const plan = calibrationPath(`2/plan/${stage}.json`);
    const planned = JSON.parse(readFileSync(plan, 'utf8')) as unknown[];
    const number = String(planned.length + 1).padStart(3, '0');

    writeFileSync(plan, JSON.stringify([...planned, [{id}]]));
    writeFileSync(
      calibrationPath(`2/out/${stage}-${number}.json`),
      JSON.stringify({
        missing: [],
        rows: [{citations: [], id, searches: [], verdict: 'hold'}],
        unanswered: [],
      })
    );
  }

  await calibrate(opened, 'calibrate');

  expect(lineOf('confirmed false in the end')).toContain('12 of 20');
  expect(reportText()).toContain(
    'known false not confirmed: wiki/concepts/Facts.md:1: Fact 1 is wrong.'
  );
});

test('the projection says which confirms are an allowance, when no repeat was asked', async () => {
  const opened = openWorld({
    judge: (rows: readonly Claim[]) =>
      judge(rows).map((row, index) =>
        isWronglyHeld(rows[index]!) ? {...row, verdict: 'false'} : row
      ),
    rejudge: (rows: readonly Claim[]) =>
      rejudge(rows).map((row, index) =>
        isWronglyHeld(rows[index]!) ? {...row, verdict: 'drop'} : row
      ),
  });

  await calibrate(opened);
  expect(reportText()).not.toContain('an allowance');

  // Cases kept from before the second look was repeated.
  for (const name of ['2', '3']) {
    const file = calibrationPath(`${name}/run.json`);
    const record = JSON.parse(readFileSync(file, 'utf8')) as object;

    writeFileSync(file, JSON.stringify({...record, isLookingTwice: undefined}));
    rmSync(calibrationPath(`${name}/plan/rejudge-late-prose.json`));
  }

  await calibrate(opened, 'calibrate');
  expect(lineOf('an allowance')).toContain('1 in 38');
});

test('the first call needs the sample', async () => {
  await expect(calibrate(openWorld(), 'calibrate')).resolves.toBe(2);
});
