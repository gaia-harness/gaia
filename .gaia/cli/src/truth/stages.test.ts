import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {execGaiaGit} from '../util/git-env.js';
import type {LedgerRow} from './ledger.js';
import {
  checkWording,
  commitToMain,
  extract,
  git,
  GUIDE,
  judge,
  rejudge,
  removeRepo,
  repo,
  reword,
  setUpRepo,
  WORDY,
  world,
  write,
} from './sweep-fixture.js';
import type {Call} from './sweep-fixture.js';
import type {Chunk, Claim, WordingToCheck} from './types.js';

// Each sweep builds real repositories and spawns git around every call.
vi.setConfig({testTimeout: 30_000});

beforeEach(setUpRepo);

afterEach(removeRepo);

const ledgerPath = (...parts: string[]): string =>
  path.join(repo.root, '.notebook/research/truth-ledger', ...parts);

const runFolder = (): string => {
  const runs = readdirSync(ledgerPath('runs'));

  return ledgerPath('runs', runs.at(-1) ?? '');
};

const ledgerRows = (): LedgerRow[] =>
  readFileSync(ledgerPath('claims.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as LedgerRow);

const reportText = (): string =>
  readFileSync(path.join(runFolder(), 'report.md'), 'utf8');

const fixWorktree = (): string => {
  const folder = path.join(repo.root, '.notebook/fix');

  git('worktree', 'add', '-q', '-b', 'fix', folder, 'origin/main');

  return folder;
};

describe('a full run', () => {
  test('finds, confirms and fixes a false statement and a wordy one, and remembers them', async () => {
    const {calls, truth} = world();

    await expect(truth('start')).resolves.toBe(0);
    await expect(truth('run')).resolves.toBe(0);

    expect(calls.map(({brief, model}) => `${brief} ${model}`)).toStrictEqual([
      'extract haiku',
      'judge sonnet',
      'judge sonnet',
      'wording opus',
      'judge sonnet',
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

/** The calls of one brief, as the claims or paths each was given. */
const asked = (calls: readonly Call[], brief: string): string[][] =>
  calls
    .filter((call) => call.brief === brief)
    .map(({rows}) =>
      (rows as (Chunk | Claim)[]).map((row) =>
        'claim' in row ? row.claim : row.path
      )
    );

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
      'judge',
      'rejudge',
      'confirm',
    ]);
  });

  test('no call takes the spending past 85% of the cap', async () => {
    const {calls, truth} = world({costUsd: 1});

    await truth('start --cap 10');
    await expect(truth('run')).resolves.toBe(3);

    // $6 is spent, and the first re-judging call would reserve $3.
    expect(calls).toHaveLength(6);

    // Raising the cap is what lets it go on.
    await expect(truth('run --cap 100')).resolves.toBe(0);
    expect(calls.length).toBeGreaterThan(6);
  });

  test('money spent elsewhere counts against the cap', async () => {
    const {calls, truth} = world();

    await truth('start --cap 100');
    await truth('charge --usd 74 --for audit');
    await expect(truth('run')).resolves.toBe(3);

    expect(calls.filter(({brief}) => brief === 'extract')).toStrictEqual([]);
  });
});

const finishFirstRun = async (): Promise<void> => {
  const {truth} = world();

  await truth('start');
  await truth('run');
  await truth('finish');
};

const SECOND = ' (second)';

const isSecond = ({claim}: {claim: string}): boolean => claim.endsWith(SECOND);

describe('a later run', () => {
  test('reads only changed lines and judges only claims something changed under', async () => {
    await finishFirstRun();
    write('wiki/concepts/Guide.md', [
      ...GUIDE.with(2, 'The script exits 2 when the lookup fails.'),
      '',
      'It exits 0 on success.',
    ]);
    commitToMain();

    const {calls, truth} = world();

    await truth('start');
    await expect(truth('run')).resolves.toBe(0);

    expect(
      (calls[0]?.rows as Chunk[]).map(({end, start}) => [start, end])
    ).toStrictEqual([
      [3, 3],
      [6, 7],
    ]);
    // The code claims: the false one again, and the true one as the sample.
    expect(asked(calls, 'judge')).toStrictEqual([
      ['The script exits 2 when the lookup fails.', 'It exits 0 on success.'],
      ['The script exits 2 when the lookup fails.', 'It exits 0 on success.'],
      [
        '# Exits 1 when the lookup fails.',
        'echo "The lookup found three results."',
      ],
      [
        '# Exits 1 when the lookup fails.',
        'echo "The lookup found three results."',
      ],
    ]);

    await truth('report');
    expect(reportText()).toContain('0 of 1 sampled claims');

    await truth('finish');
    expect(ledgerRows().map(({claim}) => claim)).toStrictEqual([
      '# Exits 1 when the lookup fails.',
      'echo "The lookup found three results."',
      'The script exits 2 when the lookup fails.',
      'It exits 0 on success.',
    ]);
  });

  test.each([
    ['finished', 'finish'],
    ['abandoned', 'abandon'],
  ])(
    'a claim a %s run did not judge keeps its verdict and evidence',
    async (_name, close) => {
      await finishFirstRun();

      const before = ledgerRows();
      const {truth} = world();

      await truth('start --full');
      await expect(truth(close)).resolves.toBe(0);

      expect(ledgerRows()).toStrictEqual(before);
      expect(existsSync(path.join(runFolder(), 'tree'))).toBe(false);
    }
  );

  test('a claim read again in other words and not judged keeps its one old row', async () => {
    await finishFirstRun();

    const before = ledgerRows();
    const {truth} = world({
      answers: {
        extract: (rows: readonly Chunk[], tree: string) =>
          extract(rows, tree).map((row) => ({
            ...row,
            claims: row.claims.map((claim) => ({
              ...claim,
              claim: `In other words: ${claim.claim}`,
            })),
          })),
        judge: () => 'nothing',
      },
    });

    await truth('start --full');
    await truth('run');
    await expect(truth('finish')).resolves.toBe(0);

    expect(ledgerRows()).toStrictEqual(before);
  });

  test('of two claims of one sentence, only the one judged again is replaced', async () => {
    const first = world({
      answers: {
        extract: (rows: readonly Chunk[], tree: string) =>
          extract(rows, tree).map((row) => ({
            ...row,
            claims: row.claims.flatMap((claim) => [
              claim,
              {...claim, claim: `${claim.claim}${SECOND}`},
            ]),
          })),
      },
    });

    await first.truth('start');
    await first.truth('run');
    await first.truth('finish');

    const before = ledgerRows();
    const {truth} = world({
      answers: {
        // The gate rejects a citation past the file's end, so the row stays unjudged.
        judge: (rows: readonly Claim[]) =>
          judge(rows).map((row, index) =>
            isSecond(rows[index]!) ?
              {
                ...row,
                citations: [
                  {end: 99, path: '.gaia/scripts/lookup.sh', start: 99},
                ],
              }
            : row
          ),
      },
    });

    await truth('start');
    await truth('run');
    await truth('finish');

    expect(before.filter(isSecond)).toHaveLength(3);
    expect(ledgerRows()).toHaveLength(before.length);
    expect(ledgerRows().filter(isSecond)).toStrictEqual(
      before.filter(isSecond)
    );
  });

  test('a statement that is gone is forgotten, not judged', async () => {
    await finishFirstRun();
    write('wiki/concepts/Guide.md', GUIDE.toSpliced(2, 2));
    commitToMain();

    const {calls, truth} = world();

    await truth('start');
    await truth('run');
    await truth('finish');

    expect(asked(calls, 'judge').flat()).not.toContain(GUIDE[2]);
    expect(ledgerRows().map(({claim}) => claim)).not.toContain(GUIDE[2]);
  });

  test('a claim nothing changed under stays, and a moved one is kept once', async () => {
    const items = Array.from(
      {length: 130},
      (_item, index) => `Item ${index} has results.`
    );

    write('wiki/concepts/List.md', [...items, GUIDE[2] ?? '']);
    commitToMain();
    await finishFirstRun();

    const before = ledgerRows().length;

    const moved = items.slice(80);

    // Fifty true ones and the false one go to the top.
    write('wiki/concepts/List.md', [
      ...moved,
      GUIDE[2] ?? '',
      ...items.slice(0, 80),
    ]);
    commitToMain();

    const {calls, truth} = world();

    await truth('start');
    await truth('run');
    await truth('finish');

    const judged = asked(calls, 'judge').flat();

    const timesJudged = (text: string | undefined): number =>
      judged.filter((claim) => claim === text).length;

    // Once by each judge, and the false one stands in two files.
    expect(new Set(moved.map((text) => timesJudged(text)))).toStrictEqual(
      new Set([2])
    );
    expect(timesJudged(GUIDE[2])).toBe(4);
    expect(ledgerRows()).toHaveLength(before);
  });

  test('a file whose extraction failed is read whole', async () => {
    const failing = world({answers: {extract: () => 'nothing'}});

    await failing.truth('start');
    await failing.truth('run');
    await failing.truth('finish');

    const {calls, truth} = world();

    await truth('start');
    await truth('run');

    expect((calls[0]?.rows as Chunk[]).map(({path: file}) => file)).toContain(
      'wiki/concepts/Guide.md'
    );
  });

  test('a printed line whose wording was not read is read next time', async () => {
    const failing = world({answers: {wording: () => 'nothing'}});

    await failing.truth('start');
    await failing.truth('run');
    await failing.truth('finish');

    const {calls, truth} = world();

    await truth('start');
    await truth('run');

    expect(asked(calls, 'wording').flat()).toContain('.gaia/scripts/lookup.sh');
  });

  test('an approved rewording nobody applied is read again', async () => {
    await finishFirstRun();

    const {calls, truth} = world();

    await truth('start');
    await truth('run');

    expect(asked(calls, 'wording').flat()).toContain('wiki/concepts/Guide.md');
  });

  test('a changelog claim now under a released heading is not judged again', async () => {
    const entry = 'It exits 4 on trouble.';

    write('CHANGELOG.md', ['# Changelog', '', '## [Unreleased]', '', entry]);
    commitToMain();
    await finishFirstRun();
    write('CHANGELOG.md', [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '## [1.0.0]',
      '',
      entry,
    ]);
    commitToMain();

    const {calls, truth} = world();

    await truth('start');
    await truth('run');

    expect(asked(calls, 'judge').flat()).not.toContain(entry);
  });

  test('finishing after the run tree was cleared keeps the evidence', async () => {
    const {truth} = world();

    await truth('start');
    await truth('run');
    rmSync(path.join(runFolder(), 'tree'), {force: true, recursive: true});

    await expect(truth('finish')).resolves.toBe(0);
    expect(ledgerRows().every(({citations}) => citations.length > 0)).toBe(
      true
    );
  });

  test('a rewording once rejected is not checked again', async () => {
    const rejecting = world({
      answers: {
        'wording-check': (rows: readonly WordingToCheck[]) =>
          checkWording(rows).map((row) => ({...row, verdict: 'reject'})),
      },
    });

    await rejecting.truth('start');
    await rejecting.truth('run');
    await rejecting.truth('finish');

    const {calls, truth} = world();

    await truth('start --full');
    await truth('run');

    expect(asked(calls, 'wording')).toHaveLength(1);
    expect(asked(calls, 'wording-check')).toStrictEqual([]);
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
  });

  await truth('start');
  await expect(truth('run')).resolves.toBe(3);

  expect(calls.map(({brief}) => brief)).toStrictEqual([
    'extract',
    'judge',
    'judge',
    'wording',
  ]);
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

test('finish closes the run even when a tree cannot be removed', async () => {
  const {truth} = world();

  await truth('start');
  await truth('run');
  writeFileSync(path.join(runFolder(), 'tree', 'stray.txt'), 'x');

  await expect(truth('finish')).resolves.toBe(2);

  const rows = ledgerRows();

  // The run is closed already, so a second finish is refused and writes nothing.
  await expect(truth('finish')).resolves.toBe(2);
  expect(ledgerRows()).toStrictEqual(rows);
  expect(rows.every(({citations}) => citations.length > 0)).toBe(true);
});

test('a claim held false and then called gone by the confirm step is listed', async () => {
  const {truth} = world({
    answers: {
      confirm: (rows: readonly Claim[]) =>
        rows.map(({id}) => ({
          gone: true,
          id,
          reason: `${id}: the sentence is not in the confirm tree`,
          verdict: 'drop',
        })),
    },
  });

  await truth('start');
  write('wiki/concepts/Guide.md', GUIDE.with(2, 'Nothing here.'));
  write('.gaia/scripts/lookup.sh', ['#!/usr/bin/env bash', 'lookup || exit 2']);
  commitToMain();
  await truth('run');
  await truth('report');

  expect(reportText()).toMatch(
    /called gone by the confirm step\n(?:\n?- .*)*\n- wiki\/concepts\/Guide\.md:3/
  );
});

test('a stopped run gives no verdict on the bar and counts its open samples', async () => {
  await finishFirstRun();

  const {truth} = world();

  await truth('start');
  await truth('report');

  expect(reportText()).toContain('0 of 0 sampled claims');
  expect(reportText()).toContain('1 of the 1 sampled are still open');
  expect(reportText()).toContain('claims no extraction found are not counted');
});

test.each([
  [
    'another process holds the run',
    'ps',
    {exitCode: 0, stderr: '', stdout: 'gaia-maintainer truth start'},
  ],
  [
    'the ledger folder cannot be registered',
    'bash',
    {exitCode: 1, stderr: 'no jq', stdout: ''},
  ],
])('start opens no run when %s', async (_name, faked, result) => {
  write('.notebook/research/truth-ledger/running.pid', ['42']);

  const {truth} = world({
    onRun: (command) => (command === faked ? result : undefined),
  });

  await expect(truth('start')).resolves.toBe(2);
  expect(existsSync(ledgerPath('open.json'))).toBe(false);
});

test('too few falses to estimate from is not reported as a pass', async () => {
  const {truth} = world();

  await truth('start');
  await truth('run');
  await truth('report');

  expect(reportText()).toContain('all strata: cannot be estimated');
  expect(reportText()).not.toContain('below the bar');
});
