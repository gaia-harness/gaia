import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {mkdirSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {realEffects} from '../audit/effects.js';
import {execGaiaGit} from '../util/git-env.js';
import {newMainCheckout} from '../util/main-checkout-fixture.js';
import {resolveEvidence} from './evidence.js';
import {changedRanges, selectRecheck, toLedgerRow} from './ledger.js';
import type {LedgerRow} from './ledger.js';
import {openTree} from './tree.js';

const SCRIPT = Array.from({length: 40}, (_item, index) => `step ${index + 1}`);
const DOC = ['# Guide', '', 'The script stops at step 20.', '', 'End.'];

let root = '';

const write = (file: string, lines: readonly string[]): void => {
  mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
  writeFileSync(path.join(root, file), `${lines.join('\n')}\n`);
};

const commit = (): string => {
  execGaiaGit(['add', '-A'], root);
  execGaiaGit(['commit', '-q', '--allow-empty', '-m', 'change'], root);

  return execGaiaGit(['rev-parse', 'HEAD'], root);
};

beforeEach(() => {
  root = newMainCheckout('truth-ledger-');
  write('.gaia/scripts/run.sh', SCRIPT);
  write('wiki/guide.md', DOC);
});

afterEach(() => {
  rmSync(root, {force: true, recursive: true});
});

type Cited = Parameters<typeof resolveEvidence>[1];

/** The guide's claim, judged true at the first commit on `cited`. */
const judged = (cited: Partial<Cited>): LedgerRow => {
  const sha = commit();
  const tree = openTree(realEffects, root);
  const evidence = resolveEvidence(tree, {
    citations: [],
    searches: [],
    ...cited,
  });

  if (!evidence.isOk) throw new Error(evidence.problem);

  return toLedgerRow(tree, {
    claim: {
      claim: 'the script stops at step 20',
      id: 'T1',
      kind: 'behavior',
      line: 3,
      path: 'wiki/guide.md',
      quote: 'stops at step 20',
      stratum: 'docs',
      surface: 'doc',
    },
    costUsd: 0.01,
    evidence: evidence.evidence,
    judges: ['judge-a'],
    sha,
    verdict: 'true',
  });
};

const STEP_20 = {
  citations: [{end: 20, path: '.gaia/scripts/run.sh', start: 20}],
};
const NO_RETRY = {
  searches: [{matches: 0, paths: ['.gaia/scripts'], pattern: 'retry'}],
};

/** Why the row is judged again after `change`, or nothing when it is kept. */
const recheckAfter = (
  cited: Partial<Cited>,
  change: () => void
): string | undefined => {
  const row = judged(cited);

  change();

  const sha = commit();

  return selectRecheck({
    effects: realEffects,
    from: row.sha,
    rows: [row],
    sampleSize: 0,
    seed: 1,
    sha,
    tree: openTree(realEffects, root),
  }).recheck[0]?.why;
};

const edited = (line: number, text: string): string[] =>
  SCRIPT.with(line - 1, text);

describe('which judged claims are judged again', () => {
  test.each([
    ['nothing changed', STEP_20, () => {}, undefined],
    [
      'the cited span moved down',
      STEP_20,
      () => {
        write('.gaia/scripts/run.sh', ['new first', 'new second', ...SCRIPT]);
      },
      undefined,
    ],
    [
      'the cited file was renamed',
      STEP_20,
      () => {
        renameSync(
          path.join(root, '.gaia/scripts/run.sh'),
          path.join(root, '.gaia/scripts/start.sh')
        );
      },
      undefined,
    ],
    [
      'the claim file was renamed',
      STEP_20,
      () => {
        renameSync(
          path.join(root, 'wiki/guide.md'),
          path.join(root, 'wiki/manual.md')
        );
      },
      undefined,
    ],
    [
      'an edit elsewhere in the cited file',
      STEP_20,
      () => {
        write('.gaia/scripts/run.sh', edited(24, 'other'));
      },
      undefined,
    ],
    [
      'an edit two lines from the citation',
      STEP_20,
      () => {
        write('.gaia/scripts/run.sh', edited(22, 'other'));
      },
      'citation',
    ],
    [
      'the cited file was deleted',
      STEP_20,
      () => {
        rmSync(path.join(root, '.gaia/scripts/run.sh'));
      },
      'citation',
    ],
    [
      'the claim line changed',
      STEP_20,
      () => {
        write('wiki/guide.md', DOC.with(2, 'The script stops at step 21.'));
      },
      'line',
    ],
    [
      'a stored search still finds nothing',
      NO_RETRY,
      () => {
        write('.gaia/scripts/run.sh', edited(20, 'other'));
      },
      undefined,
    ],
    [
      'a stored search now finds something',
      NO_RETRY,
      () => {
        write('.gaia/scripts/run.sh', edited(20, 'retry'));
      },
      'search',
    ],
  ] as const)('%s', (_name, cited, change, why) => {
    expect(recheckAfter(cited, change)).toBe(why);
  });

  test('a claim with no usable evidence, one left undecided and one judged false', () => {
    const row = judged(STEP_20);

    expect(
      selectRecheck({
        effects: realEffects,
        from: row.sha,
        rows: [
          {...row, citations: []},
          {...row, verdict: 'unsure'},
          {...row, verdict: 'false'},
        ],
        sampleSize: 0,
        seed: 1,
        sha: row.sha,
        tree: openTree(realEffects, root),
      }).recheck.map(({why}) => why)
    ).toStrictEqual(['no-evidence', 'no-evidence', 'false']);
  });

  test('a random few of the skipped claims are judged again, marked as the sample', () => {
    const row = judged(STEP_20);
    const result = selectRecheck({
      effects: realEffects,
      from: row.sha,
      rows: Array.from({length: 10}, () => row),
      sampleSize: 3,
      seed: 1,
      sha: row.sha,
      tree: openTree(realEffects, root),
    });

    expect(result.recheck.map(({why}) => why)).toStrictEqual([
      'sample',
      'sample',
      'sample',
    ]);
    expect(result.kept).toHaveLength(7);
  });
});

test('of two equal lines, a claim stays on its own', () => {
  write('wiki/guide.md', [...DOC, DOC[2] ?? '', 'x', DOC[2] ?? '']);

  const row = {...judged(STEP_20), line: 8};
  const {kept} = selectRecheck({
    effects: realEffects,
    from: row.sha,
    rows: [row],
    sampleSize: 0,
    seed: 1,
    sha: row.sha,
    tree: openTree(realEffects, root),
  });

  expect(kept[0]?.line).toBe(8);
});

test('new text is read from the changed lines, and a new file whole', () => {
  const from = commit();

  // A setting a user may have, which takes the prefixes out of a diff.
  execGaiaGit(['config', 'diff.noprefix', 'true'], root);

  write('wiki/guide.md', DOC.with(4, 'It never retries.'));
  write('wiki/new.md', ['one', 'two']);

  expect(changedRanges(realEffects, {from, root, to: commit()})).toStrictEqual([
    {end: 5, path: 'wiki/guide.md', start: 5},
    {end: 2, path: 'wiki/new.md', start: 1},
  ]);
});

test('a commit that cannot be compared is an error, not an empty change', () => {
  const to = commit();

  expect(() =>
    changedRanges(realEffects, {from: '0'.repeat(40), root, to})
  ).toThrow('cannot diff');
});

test('a search result carries no line number the git settings ask for', () => {
  commit();
  execGaiaGit(['config', 'grep.lineNumber', 'true'], root);

  const found = openTree(realEffects, root).search({
    paths: ['wiki'],
    pattern: 'step 20',
  });

  expect(found?.[0]).toMatch(/^wiki\/guide\.md:\D/);
});

test('a citation never reads outside the tree', () => {
  const outside = `../${path.basename(root)}/wiki/guide.md`;

  expect(openTree(realEffects, root).lines('wiki/guide.md')).toBeDefined();
  expect(openTree(realEffects, root).lines(outside)).toBeUndefined();
});

describe('evidence a script can check', () => {
  test.each([
    ['a bare file name', {citations: [{end: 1, path: 'run.sh', start: 1}]}],
    [
      'a range outside the file',
      {citations: [{end: 90, path: '.gaia/scripts/run.sh', start: 90}]},
    ],
    [
      'a range that ends before it starts',
      {citations: [{end: 3, path: '.gaia/scripts/run.sh', start: 5}]},
    ],
    [
      'a range too long to point at a line',
      {citations: [{end: 100, path: 'long.md', start: 1}]},
    ],
    [
      'a search that matches too much to mean anything',
      {searches: [{matches: 210, paths: ['long.md'], pattern: 'row'}]},
    ],
    ['nothing at all', {}],
    [
      'a search that counts differently',
      {searches: [{matches: 0, paths: ['.gaia/scripts'], pattern: 'step 1$'}]},
    ],
    [
      'a search over a path that holds nothing',
      {searches: [{matches: 0, paths: ['.gaia/script'], pattern: 'retry'}]},
    ],
    [
      'a pattern that cannot run',
      {searches: [{matches: 0, paths: ['.gaia/scripts'], pattern: '('}]},
    ],
  ])('%s is refused', (_name, cited) => {
    write(
      'long.md',
      Array.from({length: 210}, (_item, index) => `row ${index}`)
    );
    commit();

    expect(
      resolveEvidence(openTree(realEffects, root), {
        citations: [],
        searches: [],
        ...cited,
      }).isOk
    ).toBe(false);
  });
});
