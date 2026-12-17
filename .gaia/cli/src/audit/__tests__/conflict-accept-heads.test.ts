import {describe, expect, test} from 'vitest';
import type {RecordedAccepts} from '../accept-settle.js';
import type {Acceptance} from '../accept.js';
import {unacceptedAuthored} from '../minor-rubric.js';
import {isKeptDeferred} from '../parked-minors.js';
import {emptyAuditState} from '../state.js';
import {finding} from './comment-fixtures.js';

// A requirement-conflict accept settles a finding only on the head it was
// recorded on; on any later head the finding stands as if unaccepted.
const CONFLICT: Acceptance = {
  finding: {
    file: 'src/a.ts',
    id: 'review#9',
    isConflict: true,
    isSecurity: false,
    line: 4,
    number: 1,
    severity: 'Major',
    summary: 'The brief asks for X; the code does Y.',
  },
  reason: 'the brief asks for it',
};

const MINOR = finding({
  id: 'review#10',
  severity: 'Minor',
  summary: CONFLICT.finding.summary,
});

const ON_AN_EARLIER_HEAD = {
  everyAccept: [CONFLICT],
  headAccepts: [],
} satisfies RecordedAccepts;
const ON_THIS_HEAD = {
  everyAccept: [CONFLICT],
  headAccepts: [CONFLICT],
} satisfies RecordedAccepts;

describe('a requirement-conflict accept', () => {
  test.each([
    [
      'on an earlier head keeps a carried deferred Minor it matches',
      ON_AN_EARLIER_HEAD,
      true,
    ],
    [
      'on this head drops a carried deferred Minor it matches',
      ON_THIS_HEAD,
      false,
    ],
  ] as const)('recorded %s', (_name, accepts, isKept) => {
    expect(isKeptDeferred(accepts)({...MINOR, outcome: 'deferred'})).toBe(
      isKept
    );
  });

  test.each([
    [
      'on an earlier head leaves the full loop an authored Minor it matches',
      ON_AN_EARLIER_HEAD,
      true,
    ],
    ['on this head settles an authored Minor it matches', ON_THIS_HEAD, false],
  ] as const)('recorded %s', (_name, accepts, isTaken) => {
    const state = {...emptyAuditState(), ...accepts};

    expect(
      unacceptedAuthored({state}, () => true)({...MINOR, outcome: 'open'})
    ).toBe(isTaken);
  });
});
