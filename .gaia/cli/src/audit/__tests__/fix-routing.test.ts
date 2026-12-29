import {expect, test} from 'vitest';
import {routeUnfixable} from '../fix-routing.js';
import {fakeEffects} from './fake-effects.js';
import {finding, flowContext} from './fix-world.js';

const ENFORCED = '.gaia/scripts/enforced.sh';

test('a Minor in a file no fixer may edit is recorded with the reason, never handed to one', () => {
  const context = flowContext(fakeEffects(), async () => {
    throw new Error('no model call expected');
  });
  const routed = [
    finding({file: ENFORCED, severity: 'Minor'}),
    finding({
      file: '/elsewhere/outside.ts',
      id: 'review#2',
      severity: 'Minor',
    }),
  ];

  expect(routeUnfixable(context, routed, [ENFORCED])).toEqual([]);
  expect(routed.map(({notes, outcome}) => ({notes, outcome}))).toEqual([
    {
      notes: [
        `cannot_fix: ${ENFORCED} is on the fix verifier's enforcement list, which no fixer may edit`,
      ],
      outcome: 'recorded',
    },
    {
      notes: [
        'cannot_fix: its file is outside the repository, which no fixer may edit',
      ],
      outcome: 'recorded',
    },
  ]);
});
