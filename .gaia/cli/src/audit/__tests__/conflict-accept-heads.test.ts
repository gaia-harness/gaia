import {describe, expect, test} from 'vitest';
import type {RecordedAccepts} from '../accept-settle.js';
import type {Acceptance} from '../accept.js';
import {acceptableStopping, parkOnLeftovers} from '../leftover-settle.js';
import {unacceptedAuthored} from '../minor-rubric.js';
import {isKeptDeferred} from '../parked-minors.js';
import {addFindings} from '../review.js';
import {challenge} from '../run-repair.js';
import type {Flow} from '../run-repair.js';
import {emptyAuditState} from '../state.js';
import type {FlowContext} from '../state.js';
import {finding} from './comment-fixtures.js';
import {fakeEffects} from './fake-effects.js';
import {flowContext} from './fix-world.js';

// A requirement-conflict accept settles a finding only on the head it was
// recorded on.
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

// The finding the conflict accept matches, no longer a conflict on this head:
// its fix needs more than its scope budget.
const overBudget = () =>
  finding({
    id: 'review#11',
    outcome: 'scope-exceeded',
    severity: 'Major',
    summary: CONFLICT.finding.summary,
  });

const pastBudget = (accepts: readonly Acceptance[]): Acceptance[] =>
  accepts.map((accept) => ({
    ...accept,
    finding: {...accept.finding, isScopeExceeded: true},
  }));

const contextWith = (accepts: RecordedAccepts): FlowContext => {
  const context = flowContext(fakeEffects(), async () => {
    throw new Error('no model call expected');
  });

  Object.assign(context.state, accepts);

  return context;
};

describe('a scope-exceeded finding a requirement-conflict accept matches', () => {
  test('parks when the accept is an earlier head’s, and not when it is this head’s', () => {
    const earlier = contextWith(ON_AN_EARLIER_HEAD);
    const current = contextWith(ON_THIS_HEAD);

    earlier.state.findings = [overBudget()];
    current.state.findings = [overBudget()];

    expect(() => {
      parkOnLeftovers(earlier);
    }).toThrow('a fix needs more than its scope budget: review#11');
    expect(() => {
      parkOnLeftovers(current);
    }).not.toThrow();
  });

  test.each([
    ['an earlier head’s accept: offered', ON_AN_EARLIER_HEAD, 2],
    ['this head’s accept: not offered', ON_THIS_HEAD, 1],
  ] as const)('under another finding’s park, %s', (_name, accepts, offered) => {
    const other = finding({id: 'review#12', outcome: 'open', summary: 'other'});

    expect(
      acceptableStopping([other], [other, overBudget()], accepts)
    ).toHaveLength(offered);
  });

  test.each([
    ['an earlier head’s accept: tried again', ON_AN_EARLIER_HEAD, 'open'],
    ['this head’s accept: settled', ON_THIS_HEAD, 'scope-exceeded'],
  ] as const)('carried and re-reported, %s', (_name, accepts, outcome) => {
    const context = contextWith(accepts);

    context.state.tier = {
      ancestor: 'a'.repeat(40),
      isSpecialistSeed: false,
      paths: ['src/a.ts'],
      priorFindings: [
        {
          file: 'src/a.ts',
          id: 'review#11',
          outcome: 'scope-exceeded',
          severity: 'Major',
          summary: CONFLICT.finding.summary,
        },
      ],
      reason: 'delta',
      tier: 'delta',
    };
    addFindings(context, 'review', [
      {
        file: 'src/a.ts',
        id: 'review#11',
        severity: 'Major',
        summary: CONFLICT.finding.summary,
      },
    ]);

    expect(context.state.findings).toMatchObject([{id: 'review#11', outcome}]);
  });

  test.each([
    [
      'an earlier head’s accept leaves it to the fix',
      ON_AN_EARLIER_HEAD,
      'open',
    ],
    ['this head’s accept settles it', ON_THIS_HEAD, 'scope-exceeded'],
  ] as const)(
    'accepted as a conflict and past its budget, %s',
    async (_name, {everyAccept, headAccepts}, outcome) => {
      const context = contextWith({
        everyAccept: pastBudget(everyAccept),
        headAccepts: pastBudget(headAccepts),
      });
      const raised = {...overBudget(), outcome: 'open' as const};

      await challenge(
        {
          context,
          heldOut: [],
          steps: {challengeFindings: async () => {}},
        } as unknown as Flow,
        [raised]
      );

      expect(raised.outcome).toBe(outcome);
    }
  );
});
