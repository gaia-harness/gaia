import {expect, test} from 'vitest';
import {runStagesAfterAcceptedPark} from '../accepted-park-stages.js';
import {selectFlow} from '../audit-flow.js';
import {runDefaultFlow} from '../default-flow.js';
import {runProseTier} from '../prose-tier.js';
import {runFlow} from '../run.js';

test.each([
  [{isSpecialist: false, tier: 'full'}, runDefaultFlow],
  [{isSpecialist: true, tier: 'full'}, runFlow],
  [{isSpecialist: false, tier: 'prose'}, runProseTier],
  [{isSpecialist: false, tier: undefined}, runDefaultFlow],
] as const)('%o runs the flow it names', (options, flow) => {
  expect(selectFlow({...options, isAcceptedPark: false})).toBe(flow);
});

test('an accepted park reruns the cut stages, whatever its tier', () => {
  expect(
    selectFlow({isAcceptedPark: true, isSpecialist: false, tier: 'prose'})
  ).toBe(runStagesAfterAcceptedPark);
});
