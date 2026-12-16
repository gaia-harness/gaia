import {expect, test} from 'vitest';
import {recheckFindings, writeWholeRangeScope} from '../review-scope.js';
import {finding} from './comment-fixtures.js';
import {fakeEffects} from './fake-effects.js';
import {flowContext} from './fix-world.js';

test('the record keeps a deferred finding criterion and who decided, without the reason', () => {
  const [recorded] = recheckFindings([
    finding({
      deferral: {by: 'judge', criterion: 2, reason: 'needs a design call'},
      outcome: 'deferred',
      severity: 'Minor',
    }),
  ]);

  expect(recorded?.deferral).toEqual({by: 'judge', criterion: 2});
});

test("the record keeps a finding's scenario, category and fixer notes, and a reviewer's prior findings drop them", () => {
  const recorded = recheckFindings([
    finding({
      category: 'robustness',
      failureScenario: 'an empty list throws',
      notes: [
        'cannot_fix: needs a schema change',
        'dispute: polish; brief: none',
        'polish: rename only',
        'carried from an earlier run',
      ],
      outcome: 'recorded',
      severity: 'Minor',
    }),
  ]);

  expect(recorded[0]).toMatchObject({
    category: 'robustness',
    failure_scenario: 'an empty list throws',
    notes: [
      'cannot_fix: needs a schema change',
      'dispute: polish; brief: none',
      'polish: rename only',
    ],
  });

  const effects = fakeEffects();
  const {priorFindingsFile} = writeWholeRangeScope(
    flowContext(effects, async () => {
      throw new Error('no model call');
    }),
    {label: 'review', priorFindings: recorded}
  );
  const handed = JSON.parse(
    effects.files.get(priorFindingsFile) ?? '[]'
  ) as Record<string, unknown>[];

  expect(handed[0]).not.toHaveProperty('category');
  expect(handed[0]).not.toHaveProperty('failure_scenario');
  expect(handed[0]).not.toHaveProperty('notes');
});
