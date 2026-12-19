import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {existsSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  finishFirstRun,
  ledgerPath,
  ledgerRows,
  reportText,
  runFolder,
} from './stages-fixture.js';
import {
  commitToMain,
  GUIDE,
  removeRepo,
  setUpRepo,
  world,
  write,
} from './sweep-fixture.js';
import type {Claim} from './types.js';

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
