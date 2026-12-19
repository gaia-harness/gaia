import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {existsSync, writeFileSync} from 'node:fs';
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

  const context = {
    children: new Set<number>(),
    effects: realEffects,
    mainRoot: repo.root,
    repoRoot: repo.root,
    runFolder: runFolder(),
  };

  expect(
    leftToFind(context, openTree(realEffects, path.join(runFolder(), 'tree')))
  ).toBe(0);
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
