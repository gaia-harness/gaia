/** When an unattended run's comment says what its advisory oracles found. */
import {describe, expect, test} from 'vitest';
import type {AuditSummary} from '../comment.js';
import {renderComment} from '../comment.js';
import {summary} from './comment-fixtures.js';

const ADVISORIES =
  'The dependency check found 2 high or critical advisories; `pnpm audit` lists them.';

const UNFINISHED =
  'These checks failed or did not finish, so their results are missing: knip and advisories.';

const commentWith = (overrides: Partial<AuditSummary>): string =>
  renderComment(summary({isUnattended: true, ...overrides}));

describe('an unattended run', () => {
  test.each<[string, NonNullable<AuditSummary['oracles']>, string]>([
    ['advisories', {advisories: 2, unfinished: []}, ADVISORIES],
    [
      'one advisory',
      {advisories: 1, unfinished: []},
      'The dependency check found 1 high or critical advisory; `pnpm audit` lists it.',
    ],
    [
      'failed checks',
      {advisories: 0, unfinished: ['knip', 'advisories']},
      UNFINISHED,
    ],
    [
      'one failed check',
      {advisories: 0, unfinished: ['knip']},
      'This check failed or did not finish, so its results are missing: knip.',
    ],
    [
      'both, on one line',
      {advisories: 2, unfinished: ['knip', 'advisories']},
      `${ADVISORIES} ${UNFINISHED}`,
    ],
  ])('says %s', (_case, oracles, line) => {
    expect(commentWith({oracles}).split('\n')).toContain(line);
  });

  test('says nothing when the oracles found nothing or never ran', () => {
    expect(commentWith({oracles: {advisories: 0, unfinished: []}})).toBe(
      commentWith({})
    );
  });
});

test("a person's session reports them, so its comment does not", () => {
  expect(
    commentWith({
      isUnattended: false,
      oracles: {advisories: 2, unfinished: ['knip']},
    })
  ).toBe(commentWith({isUnattended: false}));
});
