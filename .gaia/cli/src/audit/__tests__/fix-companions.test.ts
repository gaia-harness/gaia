import {describe, expect, test} from 'vitest';
import {isCompanion, MANIFEST} from '../fix-companions.js';
import {
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const region = (paths: string[], id = 'docs') => ({
  endMarker: '<!-- end -->',
  id,
  paths,
  regenerate: {args: [], interpreter: 'node', operand: 'gen.mjs'},
  startMarker: '<!-- start -->',
});

const manifest = (files: string[], regions: object[]): string =>
  JSON.stringify({
    files: Object.fromEntries(files.map((file) => [file, 'owned'])),
    generated: 'now',
    regions,
    version: '1.0.0',
  });

/**
 * Whether the manifest counts as a companion when HEAD holds `head` and the
 * tree holds `tree`, with the manifest going from `before` to `after`.
 */
const isManifestCompanion = ({
  after,
  before,
  head,
  tree,
}: {
  after: string;
  before: string;
  head: string[];
  tree: string[];
}): boolean => {
  const world = newWorld({
    headFiles: {
      ...Object.fromEntries(head.map((file) => [file, 'x'])),
      [MANIFEST]: before,
    },
  });
  const effects = worldEffects(world);

  for (const file of tree) effects.files.set(`/tree/${file}`, 'x');
  effects.files.set(`/tree/${MANIFEST}`, after);

  return isCompanion(
    flowContext(effects, scriptedCalls([]).call, {isMaintainerRepo: true}),
    MANIFEST
  );
};

describe('the release manifest as a fix companion', () => {
  test('a deleted file leaving a region it was listed in is still an answer', () => {
    expect(
      isManifestCompanion({
        after: manifest(['a.md'], [region(['a.md'])]),
        before: manifest(['a.md', 'b.md'], [region(['a.md', 'b.md'])]),
        head: ['a.md', 'b.md'],
        tree: ['a.md'],
      })
    ).toBe(true);
  });

  test('an added file joining a region is still an answer', () => {
    expect(
      isManifestCompanion({
        after: manifest(['a.md', 'c.md'], [region(['a.md', 'c.md'])]),
        before: manifest(['a.md'], [region(['a.md'])]),
        head: ['a.md'],
        tree: ['a.md', 'c.md'],
      })
    ).toBe(true);
  });

  test('a region losing a file the fix kept is not an answer', () => {
    expect(
      isManifestCompanion({
        after: manifest(['a.md', 'b.md'], [region(['a.md'])]),
        before: manifest(['a.md', 'b.md'], [region(['a.md', 'b.md'])]),
        head: ['a.md', 'b.md'],
        tree: ['a.md', 'b.md'],
      })
    ).toBe(false);
  });

  test('any other region change is not an answer', () => {
    expect(
      isManifestCompanion({
        after: manifest(['a.md'], [region(['a.md'], 'renamed')]),
        before: manifest(['a.md', 'b.md'], [region(['a.md', 'b.md'])]),
        head: ['a.md', 'b.md'],
        tree: ['a.md'],
      })
    ).toBe(false);
  });
});
