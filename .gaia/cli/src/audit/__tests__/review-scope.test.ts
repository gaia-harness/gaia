import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import {writeReviewScope} from '../review-scope.js';
import {CODE, createTierWorld} from './tier-world.js';

const world = createTierWorld();

describe('writeReviewScope', () => {
  test('widens each hunk to its whole enclosing function and writes the findings beside it', () => {
    const before = world.git('rev-parse', 'HEAD');

    world.write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));

    const after = world.commit('fix');

    // The reader's own diff settings must not change what a review reads.
    world.git('config', 'diff.external', 'echo external');
    world.git('config', 'color.diff', 'always');
    // Nor may the repository's attributes hide the code.
    world.write('.gitattributes', 'src/** -diff\n');

    const scope = writeReviewScope(world.context(), {
      from: before,
      label: 'review',
      paths: ['src/read.ts'],
      priorFindings: [{file: 'src/read.ts', severity: 'Minor', summary: 's'}],
      to: after,
    });

    expect(scope).toBeDefined();

    const diff = readFileSync(scope?.contextFile ?? '', 'utf8');

    expect(diff).toContain(' export const read = (id: string): string => {');
    expect(diff).toContain('+  return id.trim();');
    expect(
      JSON.parse(readFileSync(scope?.priorFindingsFile ?? '', 'utf8'))
    ).toEqual([{file: 'src/read.ts', severity: 'Minor', summary: 's'}]);
  });

  test('lists a generated file by name and never its content', () => {
    const before = world.git('rev-parse', 'HEAD');

    world.write('.gitattributes', 'dist/bundle.js linguist-generated -diff\n');
    world.write('dist/bundle.js', 'const bundled = "generated-content";\n');

    const after = world.commit('fix');
    const scope = writeReviewScope(world.context(), {
      from: before,
      label: 'review',
      paths: ['dist/bundle.js'],
      priorFindings: [],
      to: after,
    });

    expect(readFileSync(scope?.contextFile ?? '', 'utf8')).toBe(
      '# Generated files changed (content not shown): dist/bundle.js\n'
    );
  });

  test('shows a binary file as differing, with none of its bytes', () => {
    const before = world.git('rev-parse', 'HEAD');

    world.write('public/image.png', 'PNG\u0000raw-image-bytes\n');

    const after = world.commit('fix');
    const scope = writeReviewScope(world.context(), {
      from: before,
      label: 'review',
      paths: ['public/image.png'],
      priorFindings: [],
      to: after,
    });
    const diff = readFileSync(scope?.contextFile ?? '', 'utf8');

    expect(diff).toContain(
      'Binary files /dev/null and b/public/image.png differ'
    );
    expect(diff).not.toContain('raw-image-bytes');
  });
});
