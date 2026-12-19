/** What the second look does not hold false is asked once more, and only a hold changes the answer. */
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {asked, ledgerRows, reportText, runFolder} from './stages-fixture.js';
import {
  commitToMain,
  extract,
  rejudge,
  removeRepo,
  setUpRepo,
  world,
  write,
} from './sweep-fixture.js';
import type {Chunk, Claim} from './types.js';

// Each sweep builds real repositories and spawns git around every call.
vi.setConfig({testTimeout: 30_000});

beforeEach(setUpRepo);

afterEach(removeRepo);

const COMMENT = '# Exits 1 when the lookup fails.';
const SENTENCE = 'The script exits 1 when the lookup fails.';

const citing = (line: number) => [
  {end: line, path: '.gaia/scripts/lookup.sh', start: line},
];

/** Clears the script's comment the first time, and answers `later` about it from then on. */
const clearsFirst = (later: object) => {
  let looks = 0;

  return (rows: readonly Claim[]) =>
    rejudge(rows).map((row, index) => {
      if (rows[index]?.claim !== COMMENT) return row;

      looks += 1;

      return looks === 1 ? {...row, verdict: 'drop'} : {...row, ...later};
    });
};

test('a claim the repeat holds false is confirmed, with what the repeat said', async () => {
  const reason = 'the repeat: lookup.sh:3 says exit 2';
  const {calls, truth} = world({
    answers: {rejudge: clearsFirst({reason, truth: 'the repeat says 2'})},
  });

  await truth('start');
  await expect(truth('run')).resolves.toBe(0);

  // The sentence was held at once, so nothing asks about it again.
  expect(asked(calls, 'rejudge')).toStrictEqual([
    [SENTENCE],
    [COMMENT],
    [COMMENT],
  ]);

  const [, first, repeat] = calls.filter(({brief}) => brief === 'rejudge');

  expect(repeat?.rows).toStrictEqual(first?.rows);
  expect(repeat?.model).toBe(first?.model);
  expect(repeat?.prompt.replaceAll('rejudge-late-', 'rejudge-')).toBe(
    first?.prompt
  );
  expect(
    calls
      .filter(({brief}) => brief === 'confirm')
      .flatMap(({rows}) => rows)
      .find((row) => (row as Claim).claim === COMMENT)
  ).toMatchObject({rv: {reason, truth: 'the repeat says 2'}});

  await truth('report');

  expect(reportText()).toContain('rejudge-late-code: $0.10');
});

test('a claim cleared twice settles on the first answer, and is not asked about a third time', async () => {
  const {calls, truth} = world({
    answers: {
      rejudge: clearsFirst({citations: citing(4), verdict: 'drop'}),
    },
  });

  await truth('start');
  await truth('run');

  const made = calls.length;

  await truth('run');
  await truth('finish');

  expect(calls).toHaveLength(made);
  expect(asked(calls, 'rejudge').flat()).toStrictEqual([
    SENTENCE,
    COMMENT,
    COMMENT,
  ]);
  expect(asked(calls, 'confirm')).toStrictEqual([[SENTENCE]]);
  expect(ledgerRows().find(({claim}) => claim === COMMENT)).toMatchObject({
    citations: [{start: 3}],
    verdict: 'true',
  });
});

test('a claim the second look finds gone is not asked about again', async () => {
  write(
    'wiki/concepts/List.md',
    Array.from({length: 12}, (_item, index) => `Item ${index} has results.`)
  );
  commitToMain();

  const {calls, truth} = world({
    answers: {
      extract: (rows: readonly Chunk[], tree: string) =>
        extract(rows, tree).map((row) => ({
          ...row,
          claims: row.claims.map((claim) =>
            claim.claim === COMMENT ?
              {...claim, quote: 'words the file never held'}
            : claim
          ),
        })),
      rejudge: (rows: readonly Claim[]) =>
        rejudge(rows).map((row, index) =>
          rows[index]?.claim === COMMENT ?
            {...row, gone: true, verdict: 'drop'}
          : row
        ),
    },
  });

  await truth('start');
  await truth('run');

  expect(asked(calls, 'rejudge')).toStrictEqual([[SENTENCE], [COMMENT]]);
});

test('a run stopped between the two looks is unfinished, and pays only for the repeat', async () => {
  const answer = clearsFirst({});
  let looks = 0;
  const first = world({
    answers: {
      rejudge: (rows: readonly Claim[]): unknown => {
        looks += 1;

        return looks > 2 ? new Error('cut off') : answer(rows);
      },
    },
  });

  await first.truth('start');
  await first.truth('run');
  await first.truth('report');

  expect(reportText()).toContain('this run is unfinished');
  expect(reportText()).toContain(
    '1 doubtful ones with a second look still owed'
  );
  expect(asked(first.calls, 'confirm')).toStrictEqual([[SENTENCE]]);

  const {calls, truth} = world();

  await truth('run');

  expect(calls.map(({brief}) => brief)).toStrictEqual(['rejudge', 'confirm']);
  expect(asked(calls, 'confirm')).toStrictEqual([[COMMENT]]);
  await truth('report');
  expect(reportText()).toContain('this run is finished');
});

test('a run recorded before the repeat existed is not asked again', async () => {
  const {calls, truth} = world({
    answers: {rejudge: clearsFirst({verdict: 'drop'})},
  });

  await truth('start');

  const file = path.join(runFolder(), 'run.json');
  const record = JSON.parse(readFileSync(file, 'utf8')) as object;

  writeFileSync(file, JSON.stringify({...record, isLookingTwice: undefined}));
  await truth('run');
  await truth('report');

  expect(asked(calls, 'rejudge')).toStrictEqual([[SENTENCE], [COMMENT]]);
  expect(reportText()).toContain('this run is finished');
});
