import {afterEach, describe, expect, test} from 'vitest';
import {rmSync} from 'node:fs';
import path from 'node:path';
import {loadPackages} from '../util/packages.js';
import {
  CACHE,
  DESCRIPTOR,
  git,
  makeLegacyRepo,
  manifestText,
  OLD,
  OLD_KEY,
  read,
  rekeyedOf,
  write,
} from './__tests__/crossing-fixture.js';
import {runMove} from './crossing-move.js';
import {runRekey} from './crossing-rekey.js';

const roots: string[] = [];

const CUSTOM_UNIT_GLOBS = '["app/**/*.spec.ts", "lib/**/*.test.ts"]';
const CUSTOM_STRICT_GLOBS =
  '[\n      "app/domain/**",\n      "app/math/**"\n    ]';

/** The shipped 2.x descriptor with the adopter's own glob lists. */
const customized = (name: string): string =>
  DESCRIPTOR(name)
    .replace('["app/**/*.test.ts"]', CUSTOM_UNIT_GLOBS)
    .replace(
      `"${OLD_KEY('StrictCandidates')}": []`,
      `"${OLD_KEY('StrictCandidates')}": ${CUSTOM_STRICT_GLOBS}`
    );

/** A 2.x install with customized lists and a second, adopter-added package. */
const customizedRepo = (): string => {
  const root = makeLegacyRepo();

  roots.push(root);
  write(root, OLD('gaia.package.json'), customized('frontend'));
  write(root, 'packages/kit/gaia.package.json', customized('kit'));
  write(
    root,
    '.gaia/packages.json',
    '[{"name":"frontend","path":"frontend"},{"name":"kit","path":"packages/kit"}]\n'
  );
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'customize']);

  return root;
};

const renamed = (text: string): string =>
  text
    .replace(`"${OLD_KEY('UnitTests')}"`, '"unitTests"')
    .replace(`"${OLD_KEY('StrictCandidates')}"`, '"strictCandidates"');

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, {force: true, recursive: true});
  }
});

describe('the crossing and the renamed descriptor keys', () => {
  test('move renames the keys in every registered package, keeping the lists', () => {
    const root = customizedRepo();
    const outcome = runMove(root);

    expect(outcome.exit).toBe(0);
    expect(outcome.lines).toContain(
      'REPORT\tglob-keys\tpackages/kit/gaia.package.json'
    );
    expect(read(root, 'packages/kit/gaia.package.json')).toBe(
      renamed(customized('kit'))
    );
    const web = read(root, 'apps/web/gaia.package.json');

    expect(web).toContain(`"unitTests": ${CUSTOM_UNIT_GLOBS}`);
    expect(web).toContain(`"strictCandidates": ${CUSTOM_STRICT_GLOBS}`);
    expect(web).not.toContain(OLD_KEY('UnitTests'));
    expect(web).not.toContain(OLD_KEY('StrictCandidates'));
    expect(git(root, ['diff', '--name-only'])).toBe('');
    const loaded = loadPackages(root);

    expect(loaded).toMatchObject({ok: true});

    // A run whose staging never landed leaves the rewrite for the rerun to stage.
    git(root, ['reset', '-q', '--', 'packages/kit']);
    const second = runMove(root);

    expect(second.exit).toBe(0);
    expect(second.lines.filter((line) => line.includes('glob-keys'))).toEqual(
      []
    );
    expect(git(root, ['diff', '--name-only'])).toBe('');
  });

  test('the walk merges the renamed baseline into the moved project cleanly', () => {
    const root = customizedRepo();
    const tree = path.join(root, CACHE, 'v2.3.1', 'tree');

    write(tree, OLD('gaia.package.json'), DESCRIPTOR('frontend'));
    write(
      tree,
      '.gaia/manifest.json',
      manifestText([OLD('gaia.package.json')])
    );
    expect(runMove(root).exit).toBe(0);
    expect(runRekey(root, {baselineTag: 'v2.3.1', extraTags: []}).exit).toBe(0);

    const baseline = path.join(
      rekeyedOf(root, 'v2.3.1'),
      'apps/web/gaia.package.json'
    );
    // The target release: the app's name and stack, and one changed value.
    const latest = path.join(root, '.gaia/local/latest.json');

    write(
      root,
      '.gaia/local/latest.json',
      renamed(DESCRIPTOR('web'))
        .replace('"app/**"', '"app/**", "test/**"')
        .replace(/\n\}\n$/u, ',\n  "stack": "web"\n}\n')
    );

    // `git merge-file -p` exits non-zero, and so throws, on any conflict.
    const merged = git(root, [
      'merge-file',
      '-p',
      path.join(root, 'apps/web/gaia.package.json'),
      baseline,
      latest,
    ]);

    expect(JSON.parse(merged)).toMatchObject({
      globs: {
        preCommitSource: ['app/**', 'test/**'],
        strictCandidates: ['app/domain/**', 'app/math/**'],
        unitTests: ['app/**/*.spec.ts', 'lib/**/*.test.ts'],
      },
      name: 'web',
    });
    expect(merged).not.toContain(OLD_KEY('UnitTests'));
  });
});
