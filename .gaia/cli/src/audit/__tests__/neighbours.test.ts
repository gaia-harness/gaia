import {describe, expect, test} from 'vitest';
import {fixerNeighbours, listedFiles} from '../neighbours.js';
import {AUDIT, flowContext, newWorld, worldEffects} from './fix-world.js';

test('a blank literal is dropped, so it matches no anchor', () => {
  expect(
    listedFiles(
      '{"neighbours": [{"file": "wiki/a.md", "literals": ["", "name"]}]}'
    )
  ).toEqual(new Map([['wiki/a.md', ['name']]]));
});

describe('fixerNeighbours', () => {
  test("a prose fix's list leaves out a neighbour no specialist audit was offered for", async () => {
    const effects = worldEffects(newWorld());
    const checked = `${AUDIT}/prose-check-neighbours.json`;

    effects.files.set(
      checked,
      '{"schema": 1, "neighbours": [{"file": ".gaia/audit/path-classes.json"}, {"file": "wiki/page.md"}], "truncated": false}\n'
    );

    const context = flowContext(effects, async () => {
      throw new Error('no model call');
    });
    const file = await fixerNeighbours(
      {...context, neighboursFile: checked},
      1
    );

    expect(JSON.parse(effects.files.get(file) ?? '')).toEqual({
      neighbours: [{file: 'wiki/page.md'}],
      schema: 1,
      truncated: false,
    });
  });
});
