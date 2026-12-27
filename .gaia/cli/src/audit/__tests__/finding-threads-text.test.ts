/** What a finding's thread says, with model-written text kept from forging markup. */
import {expect, test} from 'vitest';
import {
  acceptedText,
  declinedText,
  findingText,
  keyedMarker,
  leftText,
  markerKey,
  PLAIN_MARKER,
  raisedAgainText,
  reviewText,
} from '../finding-threads-text.js';
import {REASON_TAGS} from '../reason-tags.js';
import type {Finding, Leftover} from '../state.js';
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

const row = (tag: Leftover['tag']): Leftover => ({
  class: 'audit-recorded',
  line: raised.line ?? 0,
  path: raised.file,
  summary: raised.summary,
  tag,
});

test.each<[string, Partial<Finding>, readonly Leftover[], string]>([
  [
    'the tag its summary row has',
    {outcome: 'recorded'},
    [row(REASON_TAGS.outOfScope)],
    'Left in the code. Out of scope: needs its own issue.',
  ],
  [
    'its unsettled question',
    {outcome: 'recorded', question: 'Should an empty cart total 0?'},
    [row(REASON_TAGS.anotherRun)],
    'Left in the code. Would need another audit run. Unsettled: Should an empty cart total 0?',
  ],
  [
    'why it was deferred',
    {
      deferral: {by: 'judge', criterion: 1, reason: 'only on an empty locale'},
      outcome: 'deferred',
    },
    [],
    'Left in the code. Edge case. only on an empty locale.',
  ],
])('a finding left in the code says %s', (_name, overrides, rows, text) => {
  expect(leftText({...raised, ...overrides}, rows)).toBe(text);
});

test('a declined, an accepted and a returning finding each say so', () => {
  expect(
    declinedText({
      ...raised,
      outcome: 'refuted',
      refutation: {by: 'Challenger', reason: 'The loop is inclusive.'},
    })
  ).toBe('Not changed. Challenger: The loop is inclusive.');
  expect(acceptedText({reason: 'known limit'})).toBe(
    'Accepted as by design: known limit.'
  );
  expect(raisedAgainText(raised, false)).toBe('The audit raised this again.');
  expect(raisedAgainText(raised, true)).toContain('The total skips the last');
});
