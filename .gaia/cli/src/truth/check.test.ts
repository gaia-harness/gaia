import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {realEffects} from '../audit/effects.js';
import {resolveEvidence} from './evidence.js';
import {toLedgerRow} from './ledger.js';
import {ledgerPath} from './stages-fixture.js';
import {
  commitToMain,
  extract,
  git,
  GUIDE,
  judge,
  rejudge,
  removeRepo,
  repo,
  setUpRepo,
  world,
  write,
} from './sweep-fixture.js';
import {openTree} from './tree.js';
import type {Chunk, Claim} from './types.js';

// Real git over a real repository, on a machine that may be busy.
vi.setConfig({testTimeout: 30_000});

const COUNT = 'echo "The lookup found three results."';
const NEW_TEXT = 'It exits 1 on a bad name.';

const script = (thirdLine: string): string[] => [
  '#!/usr/bin/env bash',
  '# Exits 1 when the lookup fails.',
  thirdLine,
  COUNT,
];

const readLedger = (): string[] =>
  ['claims.jsonl', 'ledger.json'].map((name) =>
    readFileSync(ledgerPath(name), 'utf8')
  );

/** Records the script's count as true on its third line, at `commit`. */
const recordCount = (commit: string): void => {
  const tree = openTree(realEffects, repo.root);
  const file = '.gaia/scripts/lookup.sh';
  const resolved = resolveEvidence(tree, {
    citations: [{end: 3, path: file, start: 3}],
    searches: [],
  });

  if (!resolved.isOk) throw new Error(resolved.problem);

  const row = toLedgerRow(tree, {
    claim: {
      claim: 'the lookup finds three results',
      id: 'T1',
      kind: 'count',
      line: 4,
      path: file,
      quote: COUNT,
      stratum: 'scripts',
      surface: 'message',
    },
    costUsd: 0.01,
    evidence: resolved.evidence,
    judges: ['judge'],
    sha: commit,
    verdict: 'true',
  });

  mkdirSync(ledgerPath(), {recursive: true});
  writeFileSync(ledgerPath('claims.jsonl'), `${JSON.stringify(row)}\n`);
  writeFileSync(ledgerPath('ledger.json'), JSON.stringify({commit}));
};

/** A branch that changes the line the count was judged on, and adds a false statement. */
const branch = (): void => {
  git('checkout', '-q', '-b', 'feat/x');
  write('.gaia/scripts/lookup.sh', script('lookup || exit 3'));
  write('wiki/concepts/Guide.md', [...GUIDE, '', NEW_TEXT]);
  git('commit', '-q', '-a', '-m', 'change');
};

const printed = vi.spyOn(process.stdout, 'write');
const output = (): string => printed.mock.calls.map(([text]) => text).join('');

beforeEach(() => {
  printed.mockReset().mockReturnValue(true);
  setUpRepo();
});

afterEach(() => {
  removeRepo();
});

const judgedClaims = (calls: ReturnType<typeof world>['calls']): string[] =>
  calls
    .filter(({brief}) => brief === 'judge')
    .flatMap(({rows}) => rows as {claim: string}[])
    .map(({claim}) => claim)
    .toSorted((a, b) => a.localeCompare(b));

test('judges the new text and the records the branch put in doubt, and blocks nothing', async () => {
  recordCount(git('rev-parse', 'HEAD'));
  branch();

  const ledger = readLedger();
  const {calls, truth} = world();

  expect(await truth('check')).toBe(0);
  expect(judgedClaims(calls)).toStrictEqual([
    NEW_TEXT,
    'the lookup finds three results',
  ]);
  expect(calls.map(({brief}) => brief)).not.toContain('wording');
  expect(output()).toContain(`wiki/concepts/Guide.md:7: ${NEW_TEXT}`);
  expect(output()).toContain('new: It exits 2 on a bad name.');
  expect(readLedger()).toStrictEqual(ledger);
});

test('the plan names each claim and each new text it would judge', async () => {
  recordCount(git('rev-parse', 'HEAD'));
  branch();

  const {calls, truth} = world();

  expect(await truth('check --plan')).toBe(0);
  expect(calls).toHaveLength(0);
  expect(output()).toContain(
    '- .gaia/scripts/lookup.sh:4: the lookup finds three results'
  );
  expect(output()).toMatch(/^- wiki\/concepts\/Guide\.md:\d+-7$/m);
});

test('a confirmed fix names the tests that hold the old text, and says when it deletes', async () => {
  branch();

  const {truth} = world({
    answers: {
      confirm: (rows: readonly Claim[]) =>
        rejudge(rows).map((row) => ({
          ...row,
          action: 'delete',
          new: '',
          old: NEW_TEXT,
          pins: ['.gaia/tests/guide.bats'],
        })),
      extract: (rows: readonly Chunk[], tree: string) =>
        extract(rows, tree).map((row) => ({
          ...row,
          claims: row.claims.map((claim) => ({...claim, surface: 'doc'})),
        })),
    },
  });

  await truth('check');

  expect(output()).toContain(
    [
      `  - old: ${NEW_TEXT}`,
      '  - new: none, the fix deletes the old text',
      '  - tests that assert the old text: .gaia/tests/guide.bats',
    ].join('\n')
  );
});

test('a sentence the code broke is a bug to file, never a false statement to fix', async () => {
  branch();

  const {truth} = world({
    answers: {
      confirm: (rows: readonly Claim[]) =>
        rejudge(rows).map((row) => ({...row, behavior_bug: true})),
    },
  });

  await truth('check');

  expect(output()).toContain('## Confirmed false\n\nNone.');
  expect(output()).toMatch(/## Behavior bugs\n\n- wiki\/concepts\/Guide\.md:7/);
});

test('leaves out a record that was out of date before the branch', async () => {
  recordCount(git('rev-parse', 'HEAD'));
  write('.gaia/scripts/lookup.sh', script('lookup || exit 4'));
  commitToMain();
  branch();

  const {calls, truth} = world();

  await truth('check');

  expect(judgedClaims(calls)).toStrictEqual([NEW_TEXT]);
});

test('checks only the new text on a machine with no ledger, and says so', async () => {
  branch();

  const {calls, truth} = world();

  expect(await truth('check')).toBe(0);
  expect(judgedClaims(calls)).toStrictEqual([NEW_TEXT]);
  expect(output()).toContain('no usable claim ledger');
});

test('names the removed paths and flags the text still names, with no model call', async () => {
  write('.gaia/scripts/old.sh', [
    'case "$1" in',
    '  --deep) ;;',
    'esac',
    '[ "$1" = --flat ]',
  ]);
  write('wiki/concepts/Flow.md', ['x']);
  write('wiki/concepts/Main Flow.md', ['x']);
  write('.gaia/scripts/kept.sh', ['case "$1" in', '  --root) ;;', 'esac']);
  write('tools/.gaia/scripts/old.sh', ['x']);
  write('wiki/concepts/Use.md', [
    'Run `.gaia/scripts/old.sh` first.',
    'Pass `--deep` and `--flat` to it, never `--deeper`.',
    'Then `.gaia/scripts/kept.sh --root`.',
    'The one in `tools/.gaia/scripts/old.sh` stays, as does `wiki/concepts/Main Flow.md`.',
  ]);
  commitToMain();
  git('checkout', '-q', '-b', 'feat/x');
  git('rm', '-q', '.gaia/scripts/old.sh', 'wiki/concepts/Flow.md');
  git('commit', '-q', '-m', 'remove');

  const {calls, truth} = world();

  expect(await truth('check --plan')).toBe(0);
  expect(calls).toHaveLength(0);
  expect(output().match(/Use\.md:\d+: names .*/g)).toStrictEqual([
    'Use.md:1: names `.gaia/scripts/old.sh`',
    'Use.md:2: names `--deep`',
    'Use.md:2: names `--flat`',
  ]);
});

test('reads removed flags from tables, sets and list tests, and keeps a flag the code still quotes', async () => {
  const file = '.gaia/cli/src/flags.ts';

  write(file, [
    "const TABLE = {'--prune': prune, '--alias': 'alias'};",
    "const SPECS = [{flag: '--taken'}];",
    'const HELP = new Set([',
    "  '--listed',",
    ']);',
    "argv.includes('--has');",
    "if (token === '--kebab') kebab();",
    "if (token === '--moved') move();",
  ]);
  write('wiki/concepts/Use.md', [
    '`--prune` `--alias` `--taken` `--listed` `--has` `--kebab` `--moved`',
  ]);
  commitToMain();
  git('checkout', '-q', '-b', 'feat/x');
  write(file, [
    "const TABLE = {'--kebab': kebab};",
    "spawn(['--moved']);",
    "// Once took '--prune', and argv.includes('--taken').",
    'const NOTE = "it once took `--has`";',
  ]);
  git('commit', '-q', '-a', '-m', 'remove');

  const {truth} = world();

  await truth('check --plan');

  // The longest name is reported first.
  expect(output().match(/Use\.md:\d+: names .*/g)).toStrictEqual([
    'Use.md:1: names `--listed`',
    'Use.md:1: names `--prune`',
    'Use.md:1: names `--alias`',
    'Use.md:1: names `--taken`',
    'Use.md:1: names `--has`',
  ]);
});

test('a repeat counts the records in doubt with the new statements', async () => {
  recordCount(git('rev-parse', 'HEAD'));
  git('checkout', '-q', '-b', 'feat/x');
  write('wiki/concepts/Guide.md', [...GUIDE, '', NEW_TEXT]);
  git('commit', '-q', '-a', '-m', 'change');

  const first = git('rev-parse', 'HEAD');

  expect(await world().truth('check')).toBe(0);

  write('.gaia/scripts/lookup.sh', script('lookup || exit 3'));
  write('wiki/concepts/Guide.md', [
    ...GUIDE,
    '',
    NEW_TEXT,
    ...Array.from({length: 19}, (_, index) => `It exits 2 on name ${index}.`),
  ]);
  git('commit', '-q', '-a', '-m', 'change');

  const {calls, truth} = world();

  expect(await truth(`check --base ${first}`)).toBe(0);
  expect(judgedClaims(calls)).toHaveLength(20);
  expect(judgedClaims(calls)).toContain('the lookup finds three results');
});

test('exits 3 when a batch stays unfinished short of a stop, and the same command goes on', async () => {
  branch();

  const failed = world({answers: {extract: () => new Error('logged out')}});

  expect(await failed.truth('check')).toBe(3);
  expect(output()).toContain(
    'stopped (failures): a batch was still unfinished after two tries, so some claims or new text still wait for an answer\nThe same command goes on from here.'
  );

  const {calls, truth} = world();

  expect(await truth('check')).toBe(0);
  expect(judgedClaims(calls)).toStrictEqual([NEW_TEXT]);
});

test('stops finding with money left to confirm, and the same command goes on from there', async () => {
  branch();

  // Another call would fit under the cap, but not under finding's share of it.
  const stopped = world({costUsd: 10});

  expect(await stopped.truth('check')).toBe(3);
  expect(stopped.calls.map(({brief}) => brief)).toStrictEqual(['extract']);
  expect(output()).toContain(
    'goes on from here with a --cap above 15. Finding may spend $11.25 of a $15.00 cap.'
  );

  const {calls, truth} = world({answers: {judge}});

  expect(await truth('check --cap 200')).toBe(0);
  expect(calls.map(({brief}) => brief)).not.toContain('extract');
});
