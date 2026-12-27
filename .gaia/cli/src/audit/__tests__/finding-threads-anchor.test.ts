/** The lines GitHub takes a review comment on, read from a real diff. */
import {afterEach, expect, test, vi} from 'vitest';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {isInDiff, pullRequestLines} from '../finding-threads-anchor.js';
import {git, write} from './gate-manifest-repo.js';

const scratch = mkdtempSync(path.join(tmpdir(), 'thread-anchor-'));

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(scratch, {force: true, recursive: true});
});

const numbered = (edits: Record<number, string> = {}): string =>
  Array.from(
    {length: 40},
    (_line, index) => `${edits[index + 1] ?? index + 1}\n`
  ).join('');

test('a line counts when GitHub’s diff shows it, context included, whatever the person’s git config says', () => {
  const config = path.join(scratch, 'config');

  // Each of these changes what a plain `git diff` prints.
  writeFileSync(
    config,
    '[diff]\n\tnoprefix = true\n\tcontext = 9\n\tinterHunkContext = 9\n\trenames = false\n\trenameLimit = 1\n\tindentHeuristic = false\n[color]\n\tui = always\n[user]\n\tname = t\n\temail = t@example.com\n'
  );
  vi.stubEnv('GIT_CONFIG_GLOBAL', config);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');

  git(scratch, 'init', '-q', '-b', 'main', 'repo');

  const root = path.join(scratch, 'repo');

  write(root, 'src/own.ts', numbered());
  write(root, 'src/old.ts', numbered());
  write(root, 'src/gone.ts', numbered());
  write(root, 'src/a b.ts', numbered());
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');

  const base = git(root, 'rev-parse', 'HEAD').trim();

  // The hunks of 10 and 18 are one line apart, so GitHub joins them; the added
  // text reads as a file header.
  write(
    root,
    'src/own.ts',
    numbered({10: 'ten', 18: '++ b/src/forged.ts', 30: 'thirty'})
  );
  git(root, 'mv', 'src/old.ts', 'src/new.ts');
  write(root, 'src/new.ts', numbered({20: 'twenty'}));
  write(root, 'src/a b.ts', numbered({1: 'one'}));
  // Git quotes this name, so the file has no path to read.
  write(root, 'src/q"uoted.ts', '++ b/src/forged.ts\n');
  git(root, 'rm', '-q', 'src/gone.ts');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'head');

  const lines = pullRequestLines(
    {base, effects: realEffects, root},
    git(root, 'rev-parse', 'HEAD').trim()
  );

  const shown = (file: string): number[] =>
    Array.from({length: 45}, (_line, index) => index).filter((line) =>
      isInDiff(lines ?? new Map(), file, line)
    );

  expect(shown('src/own.ts')).toEqual([
    7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 27, 28, 29, 30, 31,
    32, 33,
  ]);
  expect(shown('src/new.ts')).toEqual([17, 18, 19, 20, 21, 22, 23]);
  expect(shown('src/a b.ts')).toEqual([1, 2, 3, 4]);
  expect(new Set(lines?.keys())).toEqual(
    new Set(['src/a b.ts', 'src/new.ts', 'src/own.ts'])
  );
  expect(
    pullRequestLines({base, effects: realEffects, root}, 'no-such-commit')
  ).toBeUndefined();
});

test('a block that could sit in two places is placed as GitHub places it, whatever the person’s git config says', () => {
  mkdirSync(scratch, {recursive: true});

  const config = path.join(scratch, 'config');

  writeFileSync(
    config,
    '[diff]\n\tindentHeuristic = false\n[user]\n\tname = t\n\temail = t@example.com\n'
  );
  vi.stubEnv('GIT_CONFIG_GLOBAL', config);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');

  git(scratch, 'init', '-q', '-b', 'main', 'repo');

  const root = path.join(scratch, 'repo');

  write(root, 'src/slide.ts', '1\n2\n3\n4\n5\n/**\n * c\n */\nc();\n6\n7\n8\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');

  const base = git(root, 'rev-parse', 'HEAD').trim();

  write(
    root,
    'src/slide.ts',
    '1\n2\n3\n4\n5\n/**\n * b\n */\nb();\n/**\n * c\n */\nc();\n6\n7\n8\n'
  );
  git(root, 'commit', '-q', '-a', '-m', 'head');

  const lines = pullRequestLines(
    {base, effects: realEffects, root},
    git(root, 'rev-parse', 'HEAD').trim()
  );

  expect(lines?.get('src/slide.ts')).toEqual([{first: 3, last: 12}]);
});
