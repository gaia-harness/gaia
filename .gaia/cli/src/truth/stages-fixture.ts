/** Runs a first sweep over the repository of `sweep-fixture.ts`, and reads what a sweep left behind. */
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import type {LedgerRow} from './ledger.js';
import {git, repo, world} from './sweep-fixture.js';
import type {Call} from './sweep-fixture.js';
import type {Chunk, Claim} from './types.js';

export const ledgerPath = (...parts: string[]): string =>
  path.join(repo.root, '.notebook/research/truth-ledger', ...parts);

export const runFolder = (): string => {
  const runs = readdirSync(ledgerPath('runs'));

  return ledgerPath('runs', runs.at(-1) ?? '');
};

export const ledgerRows = (): LedgerRow[] =>
  readFileSync(ledgerPath('claims.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as LedgerRow);

export const reportText = (): string =>
  readFileSync(path.join(runFolder(), 'report.md'), 'utf8');

export const fixWorktree = (): string => {
  const folder = path.join(repo.root, '.notebook/fix');

  git('worktree', 'add', '-q', '-b', 'fix', folder, 'origin/main');

  return folder;
};

/** The calls of one brief, as the claims or paths each was given. */
export const asked = (calls: readonly Call[], brief: string): string[][] =>
  calls
    .filter((call) => call.brief === brief)
    .map(({rows}) =>
      (rows as (Chunk | Claim)[]).map((row) =>
        'claim' in row ? row.claim : row.path
      )
    );

export const finishFirstRun = async (): Promise<void> => {
  const {truth} = world();

  await truth('start');
  await truth('run');
  await truth('finish');
};

export const SECOND = ' (second)';

export const isSecond = ({claim}: {claim: string}): boolean =>
  claim.endsWith(SECOND);
