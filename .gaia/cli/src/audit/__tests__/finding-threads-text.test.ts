/** What a finding's thread says, with model-written text kept from forging markup. */
import {expect, test} from 'vitest';
import {
  findingText,
  keyedMarker,
  leftText,
  markerKey,
  PLAIN_MARKER,
} from '../finding-threads-text.js';
import {REASON_TAGS} from '../reason-tags.js';
import {finding} from './comment-fixtures.js';

const raised = finding({
  failureScenario: 'A cart of two rows is short.',
  requirement: {id: 'R1', text: 'The total covers every row.'},
  summary:
    'The total <!-- gaia-audit-summary --> skips the last row. It happens in `sum()` when the cart has two rows. Fix: loop to the end.',
});

test('the opening comment gives severity and the sentence stating the problem alone, with no live marker in the text', () => {
  expect(findingText(raised)).toBe(
    '🔴 **Major** · The total <!- - gaia-audit-summary - -> skips the last row.'
  );
});

test('only a comment that opens with the marker gives its key', () => {
  expect(markerKey(`${keyedMarker('ab12')}\ntext`)).toBe('ab12');
  expect(markerKey(`quoted ${keyedMarker('ab12')}`)).toBeUndefined();
  expect(markerKey(`${PLAIN_MARKER}\ntext`)).toBeUndefined();
});

test('a finding left in the code says why, with its unsettled question', () => {
  const left = {...raised, question: 'Should an empty cart total 0?'};

  expect(
    leftText(left, [
      {
        class: 'audit-recorded',
        line: 4,
        path: left.file,
        summary: left.summary,
        tag: REASON_TAGS.anotherRun,
      },
    ])
  ).toBe(
    'Left in the code. Would need another audit run. Unsettled: Should an empty cart total 0?'
  );
});
