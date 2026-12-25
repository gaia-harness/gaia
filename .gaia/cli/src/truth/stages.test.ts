import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {execGaiaGit} from '../util/git-env.js';
import {
  asked,
  fixWorktree,
  ledgerRows,
  reportText,
  runFolder,
} from './stages-fixture.js';
import {
  commitToMain,
  extract,
  git,
  GUIDE,
  judge,
  rejudge,
  removeRepo,
  reword,
  setUpRepo,
  WORDY,
  world,
  write,
} from './sweep-fixture.js';
import type {Chunk, Claim, WordingToCheck} from './types.js';

// Each sweep builds real repositories and spawns git around every call.
vi.setConfig({testTimeout: 30_000});

beforeEach(setUpRepo);

afterEach(removeRepo);

describe('a full run', () => {
  test('finds, confirms and fixes a false statement and a wordy one, and remembers them', async () => {
    const {calls, truth} = world();

    await expect(truth('start')).resolves.toBe(0);
    await expect(truth('run')).resolves.toBe(0);

    expect(calls.map(({brief, model}) => `${brief} ${model}`)).toStrictEqual([
      'extract haiku',
      'judge sonnet',
      'wording opus',
      'judge sonnet',
      'rejudge sonnet',
      'confirm opus',
      'rejudge sonnet',
      'confirm opus',
      'wording-check opus',
    ]);

    const folder = fixWorktree();

    await expect(truth('fix --area wiki', folder)).resolves.toBe(0);
    await expect(truth('fix --area scripts', folder)).resolves.toBe(0);
    await expect(truth('fix --area wiki --wording', folder)).resolves.toBe(0);

    const guide = readFileSync(
      path.join(folder, 'wiki/concepts/Guide.md'),
      'utf8'
    );

    expect(guide).toContain('The script exits 2 when');
    expect(guide).toContain('\nRun it from the root.');
    expect(
      readFileSync(path.join(folder, '.gaia/scripts/lookup.sh'), 'utf8')
    ).toContain('# Exits 2 when');

    await expect(truth('finish')).resolves.toBe(0);

    expect(
      ledgerRows().map(({fix, path: file, verdict}) => [file, verdict, fix])
    ).toStrictEqual([
      ['.gaia/scripts/lookup.sh', 'false', 'correct'],
      ['.gaia/scripts/lookup.sh', 'true', undefined],
      ['wiki/concepts/Guide.md', 'false', 'correct'],
    ]);
    expect(existsSync(path.join(runFolder(), 'tree'))).toBe(false);
    await expect(truth('report')).resolves.toBe(2);
  });
});

describe('a run that does not get to the end', () => {
  test('a judge that failed is asked again on the next run, and nothing else is', async () => {
    const failing = world({answers: {judge: () => 'nothing'}});

    await failing.truth('start');
    await expect(failing.truth('run')).resolves.toBe(0);
    await failing.truth('report');

    expect(reportText()).toContain('prose: 1 of 1 claims not judged');

    const {calls, truth} = world();

    await expect(truth('run')).resolves.toBe(0);

    expect(calls.map(({brief}) => brief)).toStrictEqual([
      'judge',
      'judge',
      'rejudge',
      'confirm',
      'rejudge',
      'confirm',
    ]);

    const again = world();

    await expect(again.truth('run')).resolves.toBe(0);
    expect(again.calls).toStrictEqual([]);
  });

  // Finding stops at $75 and settling at $85, and a first call reserves $3.
  test('finding that runs out of money still confirms what it found', async () => {
    const {calls, truth} = world({costUsd: 0.5});

    await truth('start --cap 100');
    await truth('charge --usd 71 --for audit');
    await expect(truth('run')).resolves.toBe(3);

    expect(calls.map(({brief}) => brief)).toStrictEqual([
      'extract',
      'judge',
      'wording',
      'rejudge',
      'confirm',
      'wording-check',
    ]);
  });

  test('no call takes the spending past 85% of the cap', async () => {
    const {calls, truth} = world({costUsd: 1});

    await truth('start --cap 10');
    await expect(truth('run')).resolves.toBe(3);

    // $6 is spent, and the first call to re-judge code would reserve $3.
    expect(calls).toHaveLength(6);

    // Raising the cap is what lets it go on.
    await expect(truth('run --cap 100')).resolves.toBe(0);
    expect(calls.length).toBeGreaterThan(6);
  });

  test('a projection over the budget stops the run once the text is extracted', async () => {
    write(
      'wiki/concepts/List.md',
      Array.from({length: 700}, (_item, index) => `Item ${index} has results.`)
    );
    commitToMain();

    const {calls, truth} = world();

    // 700 claims at $0.019 each pass the $7.50 finding may spend.
    await truth('start --cap 10');
    await expect(truth('run')).resolves.toBe(3);
    expect(new Set(calls.map(({brief}) => brief))).toStrictEqual(
      new Set(['extract'])
    );

    const extracted = calls.length;

    // Asking again does not get past it; a cap with room for it does.
    await expect(truth('run')).resolves.toBe(3);
    expect(calls).toHaveLength(extracted);
    await expect(truth('run --cap 40')).resolves.toBe(0);
  });

  test('claims a judge batch closes without stop counting before the stage ends', async () => {
    write(
      'wiki/concepts/List.md',
      Array.from({length: 560}, (_item, index) => `Item ${index} has results.`)
    );
    commitToMain();

    const {truth} = world({
      answers: {
        judge: (rows: readonly Claim[]) =>
          judge(rows).map((row, index) =>
            index === 0 ? row : {...row, citations: [], searches: []}
          ),
      },
      costUsd: 0.5,
    });

    // Each full batch spends $1 and closes without 110 claims, $2.09 at the
    // expected rate.
    await truth('start --cap 18');
    await expect(truth('run')).resolves.toBe(0);
  });

  test('text expected to hold too many claims is extracted, and goes on when it holds few', async () => {
    write('wiki/concepts/Long.md', Array(20).fill('word '.repeat(1000)));
    commitToMain();

    const {truth} = world({costUsd: 0.01});

    // At the expected 36 claims per 1,000 words, judging alone would cost $13.68.
    await truth('start --cap 14');
    await expect(truth('run')).resolves.toBe(0);
  });

  test('money spent elsewhere counts against the cap', async () => {
    const {calls, truth} = world();

    await truth('start --cap 100');
    await truth('charge --usd 74 --for audit');
    await expect(truth('run')).resolves.toBe(3);

    expect(calls.filter(({brief}) => brief === 'extract')).toStrictEqual([]);
  });
});

test('a changed tree stops the run before anything is confirmed', async () => {
  const {calls, truth} = world({
    answers: {
      wording: (rows: readonly Chunk[], tree: string) => {
        writeFileSync(path.join(tree, 'stray.txt'), 'x');

        return reword(rows);
      },
    },
    isTreeChanged: true,
  });

  await truth('start');
  await expect(truth('run')).resolves.toBe(3);

  expect(calls.map(({brief}) => brief)).toStrictEqual([
    'extract',
    'judge',
    'wording',
  ]);
});

test('a command that changes the tree it judges fails its test', async () => {
  const {truth} = world({
    answers: {
      extract: (rows: readonly Chunk[], tree: string) => {
        writeFileSync(path.join(tree, 'stray.txt'), 'x');

        return extract(rows, tree);
      },
    },
  });

  await truth('start');
  await expect(truth('run')).rejects.toThrow('the command changed its tree');

  const base = git('rev-parse', 'HEAD');

  write('wiki/concepts/Guide.md', [...GUIDE, '', 'It exits 1 on a bad name.']);
  commitToMain();
  await expect(truth(`check --base ${base}`)).rejects.toThrow(
    'the command changed its tree'
  );
});

test('a rewording of text a fix replaces is left to the fix', async () => {
  const {calls, truth} = world({
    answers: {
      wording: (rows: readonly Chunk[]) =>
        reword(rows).map((row) => ({
          ...row,
          old: 'when the lookup fails.',
        })),
    },
  });

  await truth('start');
  await expect(truth('run')).resolves.toBe(0);

  expect(asked(calls, 'wording')).toHaveLength(1);
  expect(asked(calls, 'wording-check')).toStrictEqual([]);
});

test('a rewording is checked against every fact its old text states', async () => {
  const {calls, truth} = world({
    answers: {
      wording: (rows: readonly Chunk[]) =>
        reword(rows).map((row) => ({...row, line: 5})),
    },
  });

  write('wiki/concepts/Guide.md', [
    ...GUIDE.slice(0, 4),
    `${WORDY}, and it exits 2, from the root.`,
  ]);
  commitToMain();
  await truth('start');
  await truth('run');

  const [row] = calls.find(({brief}) => brief === 'wording-check')
    ?.rows as WordingToCheck[];

  expect(row?.claims.map(({claim}) => claim)).toStrictEqual([
    `${WORDY}, and it exits 2, from the root.`,
  ]);
});

test('a true sentence over wrong code is reported and not edited', async () => {
  const {truth} = world({
    answers: {
      confirm: (rows: readonly Claim[]) =>
        rejudge(rows).map((row) => ({...row, behavior_bug: true})),
    },
  });

  await truth('start');
  await truth('run');

  const folder = fixWorktree();

  await truth('fix --area wiki', folder);
  await truth('report');

  expect(execGaiaGit(['status', '--porcelain'], folder)).toBe('');
  expect(reportText()).toMatch(
    /Behavior bugs to file as issues\n(?:\n?- .*)*\n- wiki\/concepts\/Guide\.md:3/
  );
});

test('falses are confirmed against main as it is by then', async () => {
  const {calls, truth} = world();

  await truth('start');

  const pinned = git('rev-parse', 'HEAD');

  write('wiki/concepts/Guide.md', ['New first line.', ...GUIDE]);

  const moved = commitToMain();

  await expect(truth('run')).resolves.toBe(0);

  const headOf = (brief: string): string =>
    execGaiaGit(
      ['rev-parse', 'HEAD'],
      calls.find((call) => call.brief === brief)?.root ?? ''
    );

  expect(headOf('rejudge')).toBe(pinned);
  expect(headOf('confirm')).toBe(moved);
});

test('a fix a test asserts waits for a person, and stays done once recorded', async () => {
  write('.gaia/tests/lookup.bats', [
    'grep "The script exits 1 when the lookup fails."',
  ]);
  commitToMain();

  const {truth} = world();

  await truth('start');
  await truth('run');

  const folder = fixWorktree();

  await truth('fix --area wiki', folder);
  await truth('report');

  expect(reportText()).toContain('1 to finish by hand');

  const id = /- (T\S+) in wiki\/concepts\/Guide\.md/.exec(reportText())?.[1];

  await expect(truth(`fixed --ids ${id}`)).resolves.toBe(0);
  await truth('fix --area wiki', folder);
  await truth('report');

  expect(reportText()).toContain('1 of 2 done, 0 to finish by hand');
});

test.each([
  ['fixes in the main checkout', 'fix --area wiki'],
  ['an area that does not exist', 'fix --area docs'],
  ['a second run beside an open one', 'start'],
  ['a fix id the run does not hold', 'fixed --ids T999-001'],
  ['a charge of nothing', 'charge --usd 0 --for audit'],
  ['a flag it does not know', 'run --fast'],
])('refuses %s', async (_name, line) => {
  const {calls, truth} = world();

  await truth('start');
  await expect(truth(line)).resolves.toBe(2);
  expect(calls).toStrictEqual([]);
});
