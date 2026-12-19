import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {realEffects} from '../audit/effects.js';
import {leftToFind} from './projection.js';
import {
  asked,
  finishFirstRun,
  ledgerPath,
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
  removeRepo,
  repo,
  setUpRepo,
  world,
  write,
} from './sweep-fixture.js';
import {openTree} from './tree.js';
import type {Chunk, Claim} from './types.js';

// Each sweep builds real repositories and spawns git around every call.
vi.setConfig({testTimeout: 30_000});

beforeEach(setUpRepo);

afterEach(removeRepo);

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

test('a refused worktree removal does not stop the other from going', async () => {
  const {truth} = world();

  await truth('start');
  write('wiki/concepts/Other.md', ['Nothing to see.']);
  commitToMain();
  await truth('run');

  const folder = runFolder();

  writeFileSync(path.join(folder, 'confirm-tree', 'stray.txt'), 'x');

  await expect(truth('abandon')).resolves.toBe(2);
  expect(existsSync(path.join(folder, 'tree'))).toBe(false);
});

test('a start that fails while planning leaves no worktree', async () => {
  write('.notebook/research/truth-ledger/ledger.json', [
    JSON.stringify({
      commit: 'f'.repeat(40),
      notExtracted: [],
      notReadForWording: [],
      run: 'r0',
    }),
  ]);

  const {truth} = world();

  await expect(truth('start')).resolves.toBe(2);
  expect(git('worktree', 'list')).not.toContain('truth-ledger');
});

test('the next start removes what a killed start left', async () => {
  const left = ledgerPath('runs', 'killed', 'tree');

  git('worktree', 'add', '-q', '--detach', left);

  await expect(world().truth('start')).resolves.toBe(0);
  expect(existsSync(ledgerPath('runs', 'killed'))).toBe(false);
});

const usdLeftToFind = (): number =>
  leftToFind(
    {
      children: new Set<number>(),
      effects: realEffects,
      mainRoot: repo.root,
      repoRoot: repo.root,
      runFolder: runFolder(),
    },
    openTree(realEffects, path.join(runFolder(), 'tree'))
  );

test('finding has nothing left to pay for once every stage has run', async () => {
  write('.gaia/scripts/lookup.sh', [
    '#!/usr/bin/env bash',
    ...Array.from(
      {length: 100},
      (_item, index) => `# Exits 1 when lookup ${index} fails.`
    ),
  ]);
  commitToMain();

  const {truth} = world();

  await truth('start');
  await truth('run');

  expect(usdLeftToFind()).toBe(0);
});

test('a claim the judge was closed without is not left to pay for', async () => {
  const {truth} = world({
    answers: {
      judge: (rows: readonly Claim[]) =>
        judge(rows).map((row, index) =>
          // The claims beside it are accepted, so its batch closes without it.
          (
            rows[index]!.claim.includes('xits 1 ') &&
            rows[index]!.path.endsWith('lookup.sh')
          ) ?
            {...row, citations: [], searches: []}
          : row
        ),
    },
  });

  await truth('start');
  await truth('run');
  await truth('report');

  expect(reportText()).toMatch(/code text: 1 of [2-9] claims not judged/);
  expect(usdLeftToFind()).toBe(0);
});

test('a Markdown file in a code folder is read for wording', async () => {
  const {calls, truth} = world();

  await truth('start');
  await truth('run');

  expect(asked(calls, 'wording').flat()).toContain(
    '.gaia/cli/src/truth/briefs/judge.md'
  );
});

test('a claim held false and then called gone by the confirm step is listed as not settled', async () => {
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
    /not settled by the confirm step\n(?:\n?- .*)*\n- wiki\/concepts\/Guide\.md:3/
  );
});

test('a stopped run says it is unfinished and counts its open samples', async () => {
  await finishFirstRun();

  const {truth} = world();

  await truth('start');
  await truth('report');

  expect(reportText()).toContain('0 of 0 sampled claims');
  expect(reportText()).toContain('1 of the 1 sampled are still open');
  expect(reportText()).toContain('this run is unfinished');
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

test('a claim dropped from an extraction is counted in the report', async () => {
  const {truth} = world({
    answers: {
      extract: (rows: readonly Chunk[], tree: string) =>
        extract(rows, tree).map((row) => ({
          ...row,
          claims: row.claims.flatMap((claim) => [
            claim,
            {...claim, line: row.end + 1},
          ]),
        })),
    },
  });

  await truth('start');
  await truth('run');
  await truth('report');

  expect(reportText()).toContain('outside the range asked for: 3');
  expect(reportText()).toContain('prose: 0 of 1 claims not judged');
});

const isIn = (name: string, {path: file}: {path: string}): boolean =>
  file.endsWith(name);

/** Numbers every claim of one file far past its end. */
const misplaceIn = (name: string) => (rows: readonly Chunk[], tree: string) =>
  extract(rows, tree).map((row) => ({
    ...row,
    claims: row.claims.map((claim) =>
      isIn(name, row) ? {...claim, line: claim.line + 1000} : claim
    ),
  }));

test('a range that lost every claim twice is named, and left for the next run', async () => {
  const {calls, truth} = world({answers: {extract: misplaceIn('Guide.md')}});

  await truth('start');
  await truth('run');

  const [first = [], ...again] = asked(calls, 'extract');

  expect(first.length).toBeGreaterThan(1);
  expect(again).toStrictEqual([['wiki/concepts/Guide.md']]);

  await truth('report');

  expect(reportText()).toMatch(
    /asked for and still not read: wiki\/concepts\/Guide\.md:1-\d+\n/
  );
  expect(reportText()).toContain('this run is finished');
  expect(reportText()).toContain('outside the range asked for: 1');

  await truth('finish');

  expect(ledgerRows().map(({path: file}) => file)).toStrictEqual([
    '.gaia/scripts/lookup.sh',
    '.gaia/scripts/lookup.sh',
  ]);
  expect(
    JSON.parse(readFileSync(ledgerPath('ledger.json'), 'utf8'))
  ).toMatchObject({notExtracted: ['wiki/concepts/Guide.md']});
});

// A range with no claims counts as read, so a range to empty is given this one.
const stray = {
  claim: 'The script exits 1.',
  kind: 'exit-code',
  line: 9000,
  quote: 'Exits 1',
  surface: 'message',
};

const emptyEveryRange = (rows: readonly Chunk[], tree: string) =>
  extract(rows, tree).map((row) => ({...row, claims: [stray]}));

test('ranges closed unread are not left to pay for, and cause no projection stop', async () => {
  // Two batches: a third emptied in a row would stop the run.
  write('wiki/concepts/Long.md', Array(8).fill('word '.repeat(1000)));
  // Dense in claims: Long.md is expected to hold them at the same rate.
  write(
    'wiki/concepts/Dense.md',
    Array.from({length: 200}, (_item, index) => `Lookup ${index} exits.`)
  );
  commitToMain();

  const {truth} = world({
    answers: {
      extract: (rows: readonly Chunk[], tree: string) =>
        extract(rows, tree).map((row) =>
          isIn('Long.md', row) ? {...row, claims: [stray]} : row
        ),
    },
    costUsd: 0.01,
  });

  // Judging what Long.md was expected to hold would pass this.
  await truth('start --cap 14');
  await expect(truth('run')).resolves.toBe(0);
  await truth('report');

  expect(reportText()).toContain('still not read: wiki/concepts/Long.md:1-');
  expect(usdLeftToFind()).toBe(0);
});

test('a batch with every range emptied twice is closed with them unread', async () => {
  const {calls, truth} = world({
    answers: {extract: emptyEveryRange},
  });

  await truth('start');
  await truth('run');
  await truth('run');

  expect(asked(calls, 'extract')).toHaveLength(2);

  await truth('report');

  const unread = /still not read: (.*)\n/.exec(reportText())?.[1] ?? '';

  expect(unread).toContain('.gaia/scripts/lookup.sh:1-');
  expect(unread).toContain('wiki/concepts/Guide.md:1-');
  expect(reportText()).toContain('this run is finished');
});

test('a small range closed unread beside larger ones leaves nothing to pay for', async () => {
  write('wiki/concepts/Long.md', Array(10).fill('word '.repeat(1000)));
  commitToMain();

  const {truth} = world({
    answers: {extract: misplaceIn('lookup.sh')},
  });

  await truth('start');
  await truth('run');
  await truth('report');

  expect(reportText()).toContain('still not read: .gaia/scripts/lookup.sh:1-');
  expect(usdLeftToFind()).toBe(0);
});

test('three batches in a row with every range emptied stop the run', async () => {
  write('wiki/concepts/Long.md', Array(16).fill('word '.repeat(1000)));
  commitToMain();

  const {calls, truth} = world({
    answers: {extract: emptyEveryRange},
  });

  await truth('start');
  await expect(truth('run')).resolves.toBe(3);

  expect(asked(calls, 'judge')).toHaveLength(0);
});

test('a range read by a later run leaves the claims judged before it as they were', async () => {
  const cutOff = world({
    answers: {
      extract: (rows: readonly Chunk[], tree: string) =>
        rows.every((row) => isIn('lookup.sh', row)) ?
          new Error('cut off')
        : misplaceIn('lookup.sh')(rows, tree),
    },
  });

  await cutOff.truth('start');
  await cutOff.truth('run');

  const {calls, truth} = world();

  await truth('run');
  await truth('finish');

  expect(asked(calls, 'extract')).toStrictEqual([['.gaia/scripts/lookup.sh']]);
  expect(
    ledgerRows().map(({claim, verdict}) => [claim, verdict])
  ).toStrictEqual([
    ['The script exits 1 when the lookup fails.', 'false'],
    ['# Exits 1 when the lookup fails.', 'false'],
    ['echo "The lookup found three results."', 'true'],
  ]);
});
