import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {existsSync, rmSync} from 'node:fs';
import path from 'node:path';
import {
  asked,
  finishFirstRun,
  isSecond,
  ledgerRows,
  reportText,
  runFolder,
  SECOND,
} from './stages-fixture.js';
import {
  checkWording,
  commitToMain,
  extract,
  git,
  GUIDE,
  judge,
  removeRepo,
  setUpRepo,
  world,
  write,
} from './sweep-fixture.js';
import type {Chunk, Claim, WordingToCheck} from './types.js';

// Each sweep builds real repositories and spawns git around every call.
vi.setConfig({testTimeout: 30_000});

beforeEach(setUpRepo);

afterEach(removeRepo);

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

  test('a rejected rewording stays rejected after its file is renamed', async () => {
    const rejecting = world({
      answers: {
        'wording-check': (rows: readonly WordingToCheck[]) =>
          checkWording(rows).map((row) => ({...row, verdict: 'reject'})),
      },
    });

    await rejecting.truth('start');
    await rejecting.truth('run');
    await rejecting.truth('finish');
    git('mv', 'wiki/concepts/Guide.md', 'wiki/concepts/Old Guide.md');
    commitToMain();

    const {calls, truth} = world();

    await truth('start --full');
    await truth('run');

    expect(asked(calls, 'wording-check')).toStrictEqual([]);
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
