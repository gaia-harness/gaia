import {expect, test} from 'vitest';
import {recheckFindings} from '../review-scope.js';
import {finding} from './comment-fixtures.js';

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
