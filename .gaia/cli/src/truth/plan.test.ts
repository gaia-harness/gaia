import {describe, expect, test} from 'vitest';
import {batchClaims, chunkFiles, doubtfulClaims} from './batches.js';
import {areaOf, stratumOf} from './scope.js';
import type {Claim, Verdict} from './types.js';

describe('what the sweep reads', () => {
  test.each([
    ['wiki/concepts/Claude Hooks.md', 'concepts', 'wiki'],
    ['wiki/decisions/Quality Gate.md', 'docs', 'wiki'],
    ['CHANGELOG.md', 'docs', 'wiki'],
    ['.claude/skills/gaia-release/SKILL.md', 'skills', 'skills'],
    ['apps/web/.claude/skills/react-code/SKILL.md', 'skills', 'skills'],
    ['.claude/agents/pr-reviewer.md', 'agents', 'rules'],
    ['.gaia/audit/prompts/judge.md', 'agents', 'rules'],
    ['apps/web/.claude/rules/ports.md', 'rules', 'rules'],
    ['CLAUDE.md', 'rules', 'rules'],
    ['.claude/hooks/lib/a.sh', 'hooks', 'hooks'],
    ['.gaia/cli/src/audit/run.ts', 'hooks', 'hooks'],
    ['.gaia/scripts/usage.sh', 'scripts', 'scripts'],
    ['.githooks/pre-push', 'scripts', 'scripts'],
    ['.github/forensics/check-scope.sh', 'scripts', 'scripts'],
    ['.github/audit/resolve-check-base.sh', 'scripts', 'scripts'],
  ] as const)('%s is in %s', (path, stratum, area) => {
    expect(stratumOf(path)).toBe(stratum);
    expect(areaOf(stratum)).toBe(area);
  });

  test.each([
    'wiki/log.md',
    'wiki/meta/report.md',
    '.gaia/cli/src/audit/__tests__/run.test.ts',
    '.gaia/cli/src/util/argv.test.ts',
    '.gaia/cli/src/truth/sweep-fixture.ts',
    '.gaia/cli/src/fitness/rules/hooks.fixtures.ts',
    '.gaia/cli/src/fitness/test-support.ts',
    '.gaia/scripts/tests/a.bats',
    '.gaia/scripts/token-rates.json',
    'apps/web/.claude/skills/playwright-cli/SKILL.md',
    'apps/web/app/root.tsx',
  ])('%s is left out', (path) => {
    expect(stratumOf(path)).toBeUndefined();
  });
});

const claim = (index: number, path: string, stratum = 'scripts'): Claim => ({
  claim: 'c',
  id: `T${index}`,
  kind: 'count',
  line: index,
  path,
  stratum,
  surface: 'comment',
});

test('a long file is split and every line is read exactly once', () => {
  const line = 'four words are here';
  const chunks = chunkFiles(
    [
      {path: 'a.md', stratum: 'docs', text: Array(5).fill(line).join('\n')},
      {path: 'b.md', stratum: 'docs', text: line},
    ],
    8
  );

  expect(
    chunks.map(({end, path, start}) => `${path}:${start}-${end}`)
  ).toStrictEqual(['a.md:1-2', 'a.md:3-4', 'a.md:5-5', 'b.md:1-1']);
});

test('only the unreleased part of the changelog is read', () => {
  const text = '# Changelog\n\n## [Unreleased]\n\n- new\n\n## [1.0.0]\n\n- old';

  expect(
    chunkFiles([{path: 'CHANGELOG.md', stratum: 'docs', text}], 100)
  ).toMatchObject([{end: 6, start: 3}]);
});

test('claims of one file stay in one batch until it is too large', () => {
  const claims = [
    ...Array.from({length: 3}, (_item, index) => claim(index, 'a.sh')),
    ...Array.from({length: 3}, (_item, index) => claim(index + 3, 'b.sh')),
  ];

  expect(batchClaims(claims, 2).map((batch) => batch.length)).toStrictEqual([
    3, 3,
  ]);
});

const verdict = (value: Verdict['verdict'], soft = false): Verdict => ({
  citations: [],
  evidence: 'e',
  id: 'x',
  searches: [],
  soft,
  verdict: value,
});

const asMap = (rows: readonly (undefined | Verdict)[]) =>
  new Map(rows.flatMap((row, index) => (row ? [[`T${index}`, row]] : [])));

test('a false, an unsure, a loose true and a gone are looked at again', () => {
  const claims = Array.from({length: 6}, (_item, index) =>
    claim(index, 'a.sh')
  );
  const said = [
    verdict('false'),
    undefined,
    verdict('unsure'),
    verdict('true', true),
    verdict('true'),
    verdict('gone'),
  ];

  expect(
    doubtfulClaims(claims, asMap(said)).map(({id, why}) => [id, why])
  ).toStrictEqual([
    ['T0', 'false'],
    ['T2', 'unsure'],
    ['T3', 'soft'],
    ['T5', 'gone'],
  ]);
});
