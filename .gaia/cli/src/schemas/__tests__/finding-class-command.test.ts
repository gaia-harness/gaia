import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {run} from '../finding-class-command.js';

describe('gaia finding-class', () => {
  let repoRoot: string;

  beforeEach(() => {
    repoRoot = mkdtempSync(path.join(tmpdir(), 'finding-class-command-'));
    execFileSync('git', ['init', '-q'], {cwd: repoRoot});
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(repoRoot, {force: true, recursive: true});
  });

  const writeVocabulary = (content: string): void => {
    mkdirSync(path.join(repoRoot, '.gaia'), {recursive: true});
    writeFileSync(
      path.join(repoRoot, '.gaia', 'finding-classes.json'),
      content
    );
  };

  test.each([
    ['audit/defect', 0],
    ['knip/unused-export', 0],
    ['holistic/not-a-seeded-class', 1],
    ['free text', 1],
  ])('built-in vocabulary: %s exits %i', (findingClass, exitCode) => {
    expect(run([findingClass], {cwd: repoRoot})).toBe(exitCode);
  });

  test('the project vocabulary widens the built-in one', () => {
    expect(run(['team/flaky-fixture'], {cwd: repoRoot})).toBe(1);
    writeVocabulary(
      JSON.stringify({classes: ['team/flaky-fixture'], oracle_prefixes: []})
    );
    expect(run(['team/flaky-fixture'], {cwd: repoRoot})).toBe(0);
  });

  test('an unreadable project vocabulary fails closed, even for a built-in class', () => {
    writeVocabulary('{not json');
    expect(run(['audit/defect'], {cwd: repoRoot})).toBe(1);
  });

  test('a missing or extra argument is a usage error', () => {
    expect(run([], {cwd: repoRoot})).toBe(2);
    expect(run(['audit/defect', 'extra'], {cwd: repoRoot})).toBe(2);
  });
});
