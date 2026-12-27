/** What a finding's thread says, with model-written text kept from forging markup. */
import {expect, test} from 'vitest';
import {
  findingText,
  keyedMarker,
  leftText,
  markerKey,
  PLAIN_MARKER,
  reviewText,
} from '../finding-threads-text.js';
import {REASON_TAGS} from '../reason-tags.js';
import {finding} from './comment-fixtures.js';

const raised = finding({
  failureScenario: 'A cart of two rows <!-- gaia-audit-summary --> is short.',
  summary: 'The total skips the last row. Fix: loop to the end.',
});

test('the opening comment gives severity, problem, impact and fix, with no live marker in the text', () => {
  expect(findingText(raised)).toBe(
    [
      '🔴 **Major** · The total skips the last row.',
      '**Impact:** A cart of two rows <!- - gaia-audit-summary - -> is short.',
      '**Suggested fix:** loop to the end.',
    ].join('\n\n')
  );
});

test('only a comment that opens with the marker gives its key', () => {
  expect(markerKey(`${keyedMarker('ab12')}\ntext`)).toBe('ab12');
  expect(markerKey(`quoted ${keyedMarker('ab12')}`)).toBeUndefined();
  expect(markerKey(`${PLAIN_MARKER}\ntext`)).toBeUndefined();
});

test('a review says the audit is still running, what found its findings and where the verdict comes', () => {
  const first = reviewText({
    count: 2,
    isFirst: true,
    models: ['Opus', 'Fable'],
  });

  expect(first).toContain('still running');
  expect(first).toContain('found 2 findings');
  expect(first).toContain('with Opus and Fable');
  expect(first).toContain('verdict comes in its summary comment');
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
