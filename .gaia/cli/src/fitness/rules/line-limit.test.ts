import {afterEach, describe, expect, test} from 'vitest';
import {rmSync} from 'node:fs';
import path from 'node:path';
import {execGaiaGitRaw} from '../../util/git-env.js';
import {runCheck} from '../check.js';
import {
  createScratchProject,
  expectFixtureParity,
  FIXTURE_PARITY_TIMEOUT_MS,
} from '../test-support.js';
import type {Finding, FixtureProject} from '../types.js';
import {filler} from './authoring.fixtures.js';
import {
  LINE_LIMIT_FIXTURES,
  maintainerChange,
  SCRIPT_PATH,
  TEST_PATH,
} from './line-limit.fixtures.js';
import {LINE_LIMIT_RULES} from './line-limit.js';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const findingsOf = (
  project: FixtureProject,
  base?: string
): readonly Finding[] => {
  const scratch = createScratchProject({...project, git: true});

  cleanups.push(scratch.cleanup);

  return runCheck({
    base: base ?? scratch.base,
    catalog: LINE_LIMIT_RULES,
    env: scratch.env,
    root: scratch.root,
    scope: 'all',
  }).findings;
};

const summaryOf = (project: FixtureProject): string[] =>
  findingsOf(project).map(
    (finding) => `${finding.severity} ${finding.rule_id} ${finding.file}`
  );

/** The summary of a change taking `file` from `before` lines to `after`. */
const growing = (before: number, after: number, file = SCRIPT_PATH): string[] =>
  summaryOf(
    maintainerChange({[file]: filler(before)}, {[file]: filler(after)})
  );

const MAX = 'authoring.harness.max-lines';
const GROWTH = 'authoring.harness.growth';
const NEW = 'authoring.harness.new-file';
const TESTS = 'authoring.harness.tests';

/** The findings of a change that also deletes `removed`. */
const findingsOfMove = (
  removed: string,
  project: FixtureProject
): readonly Finding[] => {
  const scratch = createScratchProject(project);

  cleanups.push(scratch.cleanup);
  execGaiaGitRaw(['-C', scratch.root, 'rm', '-q', removed], scratch.root);

  return runCheck({
    base: scratch.base,
    catalog: LINE_LIMIT_RULES,
    env: scratch.env,
    root: scratch.root,
    scope: 'all',
  }).findings;
};

describe('line-limit rules', () => {
  test(
    'every rule has a red and a green fixture',
    () => {
      expectFixtureParity(LINE_LIMIT_RULES, LINE_LIMIT_FIXTURES);
    },
    FIXTURE_PARITY_TIMEOUT_MS
  );

  test('crossing the limit is a warning that names both sizes', () => {
    const [finding, ...rest] = findingsOf(
      maintainerChange(
        {[SCRIPT_PATH]: filler(390)},
        {[SCRIPT_PATH]: filler(420)}
      )
    );

    expect(rest).toEqual([]);
    expect(finding).toMatchObject({
      file: SCRIPT_PATH,
      rule_id: MAX,
      severity: 'warning',
    });
    expect(finding?.message).toContain('420 lines (390 at the base)');
  });

  test('a new file fails from the first line over the limit', () => {
    const newFile = (lines: number): string[] =>
      summaryOf(maintainerChange({}, {[SCRIPT_PATH]: filler(lines)}));

    expect(newFile(400)).toEqual([]);
    expect(newFile(401)).toEqual([`error ${NEW} ${SCRIPT_PATH}`]);
    expect(
      findingsOf(maintainerChange({}, {[SCRIPT_PATH]: filler(401)}))[0]?.message
    ).toBe(
      'The new file is 401 lines, over the 400 line limit for a harness code file.'
    );
  });

  test('an existing test file over the limit is judged only on its growth, under rules of its own', () => {
    expect(growing(600, 600, TEST_PATH)).toEqual([]);
    expect(growing(600, 620, TEST_PATH)).toEqual([
      `warning ${TESTS}.max-lines ${TEST_PATH}`,
    ]);
    expect(growing(600, 900, TEST_PATH)).toEqual([
      `error ${TESTS}.growth ${TEST_PATH}`,
    ]);
  });

  test('a test file renamed to another test file is measured against its size', () => {
    const findings = findingsOfMove(
      '.gaia/cli/src/example/index.test.ts',
      maintainerChange(
        {'.gaia/cli/src/example/index.test.ts': filler(900)},
        {'.gaia/cli/src/example/__tests__/example.test.ts': filler(900)}
      )
    );

    expect(findings).toEqual([]);
  });

  test('a renamed file already over the limit passes', () => {
    const findings = findingsOfMove(
      SCRIPT_PATH,
      maintainerChange(
        {[SCRIPT_PATH]: filler(900)},
        {'.gaia/scripts/example-core.sh': filler(900)}
      )
    );

    expect(findings).toEqual([]);
  });

  test('growth past a quarter of the base size fails, once, naming both sizes', () => {
    const [finding, ...rest] = findingsOf(
      maintainerChange(
        {[SCRIPT_PATH]: filler(400)},
        {[SCRIPT_PATH]: filler(501)}
      )
    );

    expect(rest).toEqual([]);
    expect(finding).toMatchObject({rule_id: GROWTH, severity: 'error'});
    expect(finding?.message).toContain('from 400 to 501 lines');
  });

  test('a renamed file is measured against its size under the old path', () => {
    const moved = '.gaia/scripts/example-core.sh';
    // The new lines are over half the bytes, so git scores the pair under its
    // default.
    const [finding, ...rest] = findingsOfMove(
      SCRIPT_PATH,
      maintainerChange({[SCRIPT_PATH]: filler(450)}, {[moved]: filler(900)})
    );

    expect(rest).toEqual([]);
    expect(finding).toMatchObject({file: moved, rule_id: GROWTH});
    expect(finding?.message).toContain('from 450 to 900 lines');
  });

  test.each([
    {from: '.gaia/scripts/tests/example.sh', name: 'a test directory'},
    {from: 'scripts/example.sh', name: 'outside the harness'},
  ])('a file renamed from $name is measured against its size', ({from}) => {
    const findings = findingsOfMove(
      from,
      maintainerChange(
        {[from]: filler(450)},
        {'.gaia/scripts/example-core.sh': filler(900)}
      )
    );

    expect(findings).toMatchObject([{rule_id: GROWTH}]);
  });

  test.each([
    {
      baseLines: 1069,
      from: '.gaia/cli/src/example/__tests__/index.test.ts',
      name: 'renamed from a test into other harness code',
      shared: 900,
      to: '.gaia/cli/src/example/index-harness.ts',
    },
    {
      baseLines: 400,
      from: SCRIPT_PATH,
      name: 'sharing under half its content with a deleted file',
      // About 40% of the new file's bytes, and under nine tenths of the old.
      shared: 350,
      to: '.gaia/scripts/example-sync.sh',
    },
  ])('a file $name fails as new', ({baseLines, from, shared, to}) => {
    const findings = findingsOfMove(
      from,
      maintainerChange(
        {[from]: filler(baseLines)},
        {[to]: `${filler(shared)}${filler(900 - shared, 'new')}`}
      )
    );

    expect(findings).toMatchObject([
      {file: to, rule_id: NEW, severity: 'error'},
    ]);
  });

  test('growth past a quarter that carries a file across the limit fails', () => {
    expect(growing(330, 420)).toEqual([`error ${GROWTH} ${SCRIPT_PATH}`]);
  });

  test.each([
    ['at the limit', 300, 400],
    ['unchanged over the limit', 600, 600],
    ['shrunk but still over the limit', 600, 500],
  ])('a file %s reports nothing', (_name, before, after) => {
    expect(growing(before, after)).toEqual([]);
  });

  test('a small file growing by more than a quarter reports nothing', () => {
    expect(growing(10, 300)).toEqual([]);
  });

  test('without a base nothing runs', () => {
    const scratch = createScratchProject(
      maintainerChange({}, {[SCRIPT_PATH]: filler(900)})
    );

    cleanups.push(scratch.cleanup);

    expect(
      runCheck({
        catalog: LINE_LIMIT_RULES,
        env: scratch.env,
        root: scratch.root,
        scope: 'all',
      }).findings
    ).toEqual([]);
  });

  test('a base blob that cannot be read stops the run rather than reading as a new file', () => {
    const scratch = createScratchProject({
      ...maintainerChange(
        {[SCRIPT_PATH]: filler(450)},
        {[SCRIPT_PATH]: filler(900)}
      ),
      git: true,
    });

    cleanups.push(scratch.cleanup);
    const blob = execGaiaGitRaw(
      ['-C', scratch.root, 'rev-parse', `${scratch.base}:${SCRIPT_PATH}`],
      scratch.root
    ).trim();

    // As in a partial (blob-filtered) clone: the tree lists the file, its blob is gone.
    rmSync(
      path.join(scratch.root, '.git/objects', blob.slice(0, 2), blob.slice(2))
    );

    expect(() =>
      runCheck({
        base: scratch.base,
        catalog: LINE_LIMIT_RULES,
        env: scratch.env,
        root: scratch.root,
        scope: 'all',
      })
    ).toThrow(/Command failed/);
  });

  test('a base that names no commit stops the run', () => {
    expect(() =>
      findingsOf(maintainerChange({}, {[SCRIPT_PATH]: filler(10)}), 'no-such')
    ).toThrow('--base no-such names no commit');
  });

  test('without the maintainer marker nothing runs', () => {
    expect(
      summaryOf({
        baseFiles: {[SCRIPT_PATH]: filler(400)},
        files: {[SCRIPT_PATH]: filler(900)},
      })
    ).toEqual([]);
  });

  test.each([
    '.claude/hooks/big.sh',
    '.gaia/cli/src/example/big.ts',
    '.gaia/scripts/big.mjs',
    '.github/audit/big.sh',
    '.github/workflows/big.yml',
    '.github/actions/example/action.yml',
  ])('%s is in scope', (file) => {
    expect(summaryOf(maintainerChange({}, {[file]: filler(401)}))).toEqual([
      `error ${NEW} ${file}`,
    ]);
  });

  test.each([
    '.gaia/tests/lib/big.sh',
    '.gaia/tests/lib/big.bats',
    '.gaia/cli/src/example/big.test.ts',
    '.gaia/cli/src/example/__tests__/big.ts',
    '.gaia/cli/src/example/big.fixtures.ts',
    '.gaia/cli/src/example/big-fixture.ts',
    '.gaia/cli/src/example/fixtures.ts',
    '.gaia/cli/src/example/test-support.ts',
    '.github/audit/tests/big.bats',
  ])('%s is in scope as a test file', (file) => {
    expect(summaryOf(maintainerChange({}, {[file]: filler(401)}))).toEqual([
      `error ${TESTS}.new-file ${file}`,
    ]);
  });

  test.each([
    '.gaia/cli/test-fixtures/example/big.ts',
    '.gaia/tests/fixtures/big.sh',
    '.gaia/cli/gaia',
    '.gaia/state-registry.json',
    '.gaia/release-scrub.yml',
    '.github/ISSUE_TEMPLATE/big.yml',
    '.claude/skills/example/SKILL.md',
    'apps/web/app/big.ts',
    'scripts/big.sh',
  ])('%s is out of scope', (file) => {
    expect(summaryOf(maintainerChange({}, {[file]: filler(401)}))).toEqual([]);
  });
});
