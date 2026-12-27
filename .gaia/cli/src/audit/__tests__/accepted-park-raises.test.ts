/**
 * A defect a cut-short park left standing that the rerun's PR review or a fix
 * review raises again: as a Critical or Major, both entries stay, each settled on
 * its own; as a Minor a fix takes, the raise keeps the class.
 */
import {describe, expect, test} from 'vitest';
import type {FlowSteps} from '../flow-steps.js';
import {addFindings} from '../review.js';
import type {Finding} from '../state.js';
import {NO_FIX, raiseOver, STANDING} from './accepted-park-world.js';

// How a raise ends, as the steps that end it so.
const endings = {
  fixed: {},
  'refuted by the challenger': {
    challengeFindings: async (_context, findings) => {
      for (const raised of findings) {
        Object.assign(raised, {
          outcome: 'refuted',
          refutation: {by: 'Challenger', reason: 'it cannot happen'},
        });
      }
    },
  },
  'still standing': {
    judgeFinding: async () => {
      throw new Error('stopped');
    },
    runFix: async () => NO_FIX,
  },
} satisfies Record<string, Partial<FlowSteps>>;

const committedFix: FlowSteps['runFix'] = async (_context, _label, targets) => {
  for (const target of targets) target.outcome = 'fixed';

  return {...NO_FIX, isCommitted: true};
};

type Entry = [Finding['severity'], Finding['outcome']];

const KEPT = 'review#2';
const RAISE = 'pr-review#1';

const entries = (findings: readonly Finding[]): Record<string, Entry> =>
  Object.fromEntries(
    findings.map(({id, outcome, severity}) => [id, [severity, outcome]])
  );

describe('a carried finding a review raises again as a Critical or Major', () => {
  // The carried entry settles as if nothing raised it: a Minor the park left
  // open is fixed when a fix lands, any other keeps its outcome.
  test.each<[Entry, Finding['outcome']]>([
    [['Minor', 'open'], 'fixed'],
    [['Minor', 'recorded'], 'recorded'],
    [['Minor', 'protected'], 'protected'],
    [['Minor', 'scope-exceeded'], 'scope-exceeded'],
    [['Minor', 'deferred'], 'deferred'],
    [['Major', 'recorded'], 'recorded'],
    [['Critical', 'recorded'], 'recorded'],
  ])(
    '%j stays in the run beside a raise that is fixed, refuted or still standing, and ends %s once a fix lands',
    async ([severity, outcome], settled) => {
      for (const [ending, raise] of [
        ['fixed', 'fixed'],
        ['refuted by the challenger', 'refuted'],
        ['still standing', 'open'],
      ] as const) {
        const {context} = await raiseOver(
          {outcome, severity},
          {severity: 'Major'},
          endings[ending]
        );

        expect(entries(context.state.findings)).toEqual({
          [KEPT]: [severity, raise === 'open' ? outcome : settled],
          [RAISE]: ['Major', raise],
        });
      }
    }
  );

  test('is still listed when the fix review says the defect stands under its id', async () => {
    const {context} = await raiseOver(
      {outcome: 'open'},
      {severity: 'Major'},
      {
        runFix: committedFix,
        runReview: async (flow) =>
          addFindings(flow, 'pr-review-fix-review', [
            {
              file: 'src/own.ts',
              id: KEPT,
              severity: 'Minor',
              summary: STANDING.summary,
            },
          ]),
      }
    );

    expect(entries(context.state.findings)).toEqual({
      [KEPT]: ['Minor', 'recorded'],
      [RAISE]: ['Major', 'fixed'],
    });
  });

  test.each([
    ['refuted, leaves the run to finish', 'refuted by the challenger'],
    ['standing, stops the run', 'still standing'],
  ] as const)(
    'stays fixed when a fix review raises its failed fix as a new Major: %s',
    async (_name, ending) => {
      const {context} = await raiseOver(
        {outcome: 'open'},
        // Off the own lines, so the carried one alone is fixed.
        {file: 'src/other.ts', summary: 'an unrelated nit'},
        {
          ...endings[ending],
          runFix: committedFix,
          runReview: async (flow) =>
            addFindings(flow, 'pr-review-fix-review', [
              {
                file: 'src/own.ts',
                severity: 'Major',
                summary: STANDING.summary,
              },
            ]),
        }
      );
      const isRefuted = ending === 'refuted by the challenger';

      expect(entries(context.state.findings)).toMatchObject({
        [KEPT]: ['Minor', 'fixed'],
        'pr-review-fix-review#1': ['Major', isRefuted ? 'refuted' : 'open'],
      });
      expect(context.state.routeReason.includes('Error: stopped')).toBe(
        !isRefuted
      );
    }
  );

  test('keeps its id from a finding the fix review adds', async () => {
    const id = 'pr-review-fix-review#1';
    const {context} = await raiseOver(
      {id},
      {severity: 'Major'},
      {
        runFix: committedFix,
        runReview: async (flow) =>
          addFindings(flow, 'pr-review-fix-review', [
            {file: 'src/z.ts', severity: 'Minor', summary: 'another defect'},
          ]),
      }
    );

    expect(
      context.state.findings
        .filter((entry) => entry.id === id)
        .map(({summary}) => summary)
    ).toEqual([STANDING.summary]);
    expect(context.state.findings).toHaveLength(3);
  });
});

test('a Minor raised again with no class keeps the recorded one', async () => {
  const {context} = await raiseOver(
    {category: 'holistic/swallowed-error'},
    {category: 'defect'}
  );

  expect(context.state.findings).toMatchObject([
    {category: 'holistic/swallowed-error', id: RAISE, outcome: 'fixed'},
  ]);
});
