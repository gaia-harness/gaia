/** A run with rewordings found and not yet checked never reads as finished. */
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {reportText, runFolder} from './stages-fixture.js';
import {
  git,
  judge,
  removeRepo,
  repo,
  setUpRepo,
  world,
} from './sweep-fixture.js';
import type {Claim} from './types.js';

// Each sweep builds real repositories and spawns git around every call.
vi.setConfig({testTimeout: 30_000});

beforeEach(setUpRepo);

afterEach(removeRepo);

const OWES_WORDING =
  'this run is unfinished, with rewordings still to read or check';

/** No claim is in doubt, so only the rewording is left to settle. */
const allTrue = (rows: readonly Claim[]) =>
  judge(rows).map((row) => ({...row, verdict: 'true'}));

test('a run that ended before the rewording check was planned is unfinished', async () => {
  const {truth} = world({answers: {judge: allTrue}});

  await truth('start');
  git('remote', 'set-url', 'origin', path.join(repo.root, 'nowhere'));
  await expect(truth('run')).resolves.toBe(2);
  await truth('report');

  expect(reportText()).toContain(OWES_WORDING);

  git('remote', 'set-url', 'origin', repo.remote);
  await expect(truth('run')).resolves.toBe(0);
  await truth('report');

  expect(reportText()).toContain('this run is finished');
});

test('a rewording found after the check was planned leaves the run unfinished', async () => {
  const {truth} = world({answers: {judge: allTrue}});

  await truth('start');
  await truth('run');
  // As a kill leaves it when an earlier call planned the check with nothing found.
  writeFileSync(path.join(runFolder(), 'plan/wording-check.json'), '[]');
  rmSync(path.join(runFolder(), 'out/wording-check-001.json'));
  await truth('report');

  expect(reportText()).toContain(OWES_WORDING);
});
