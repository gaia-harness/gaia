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
});
