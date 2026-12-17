/**
 * A defect a cut-short park left standing that the rerun's PR review raises
 * again as a Critical or Major: which entries the run ends with, by how the
 * raise ended.
 */
import {describe, expect, test} from 'vitest';
import type {FlowSteps} from '../flow-steps.js';
import {heldRunFindings} from '../review-scope.js';
import {addFindings} from '../review.js';
import type {Finding} from '../state.js';
import {
  NO_FIX,
  raisedAgain,
  raiseOver,
  rerun,
  STANDING,
} from './accepted-park-world.js';

const challengedAs = (fields: Partial<Finding>): Partial<FlowSteps> => ({
  challengeFindings: async (_context, findings) => {
    for (const raised of findings) Object.assign(raised, fields);
  },
});

const leftToJudge: Partial<FlowSteps> = {
  judgeFinding: async () => ({
    approach: '',
    asked: 'review',
    decision: 'refute',
    evidence: '',
    reasoning: 'It cannot happen.',
  }),
  runFix: async () => NO_FIX,
};

// How a raise ends, as the steps that end it so.
const endings = {
  'downgraded to Major': challengedAs({
    challenger: 'downgrade',
    severity: 'Major',
  }),
  'downgraded to Minor': challengedAs({
    challenger: 'downgrade',
    severity: 'Minor',
  }),
  fixed: {},
  'refuted by the challenger': challengedAs({
    challenger: 'refuted',
    outcome: 'refuted',
    refutation: {by: 'Challenger', reason: 'it cannot happen'},
  }),
  'refuted by the judge': leftToJudge,
  'refuted by the requirements': {
    runFix: async (_context, _label, findings) => {
      for (const raised of findings) {
        Object.assign(raised, {
          outcome: 'disputed',
          refutation: {by: 'Requirements', reason: 'allowed'},
        });
      }

      return NO_FIX;
    },
  },
  'still open': {
    judgeFinding: async () => {
      throw new Error('stopped');
    },
    runFix: async () => NO_FIX,
  },
} satisfies Record<string, Partial<FlowSteps>>;

type Entry = [Finding['severity'], Finding['outcome']];

const KEPT = 'review#2';
const RAISE = 'pr-review#1';

const entries = (findings: readonly Finding[]): Record<string, Entry> =>
  Object.fromEntries(
    findings.map(({id, outcome, severity}) => [id, [severity, outcome]])
  );

describe('a carried finding the PR review raises again as a Critical or Major', () => {
  test.each<
    [Entry, Finding['severity'], keyof typeof endings, Record<string, Entry>]
  >([
    // A fixed raise leaves the one entry.
    ...(
      [
        ['Minor', 'open'],
        ['Minor', 'recorded'],
        ['Minor', 'protected'],
        ['Minor', 'scope-exceeded'],
        ['Minor', 'deferred'],
        ['Major', 'recorded'],
        ['Critical', 'recorded'],
      ] as const
    ).map(
      ([severity, outcome]): [
        Entry,
        Finding['severity'],
        'fixed',
        Record<string, Entry>,
      ] => [
        [severity, outcome],
        'Major',
        'fixed',
        {[RAISE]: ['Major', 'fixed']},
      ]
    ),
    [
      ['Critical', 'recorded'],
      'Critical',
      'downgraded to Major',
      {[RAISE]: ['Major', 'fixed']},
    ],
    [
      ['Minor', 'open'],
      'Major',
      'downgraded to Minor',
      {[RAISE]: ['Minor', 'fixed']},
    ],
    // One still standing lists both, and no fix takes the carried one.
    [
      ['Minor', 'open'],
      'Major',
      'still open',
      {[KEPT]: ['Minor', 'open'], [RAISE]: ['Major', 'open']},
    ],
    [
      ['Critical', 'recorded'],
      'Major',
      'still open',
      {[KEPT]: ['Critical', 'recorded'], [RAISE]: ['Major', 'open']},
    ],
    // A refuted one leaves the carried entry to settle on its own: an open
    // Minor is fixed, or recorded when the raise is refuted after the fix.
    [
      ['Minor', 'open'],
      'Major',
      'refuted by the challenger',
      {[KEPT]: ['Minor', 'fixed'], [RAISE]: ['Major', 'refuted']},
    ],
    [
      ['Minor', 'deferred'],
      'Critical',
      'refuted by the challenger',
      {[KEPT]: ['Minor', 'deferred'], [RAISE]: ['Critical', 'refuted']},
    ],
    [
      ['Major', 'recorded'],
      'Major',
      'refuted by the challenger',
      {[KEPT]: ['Major', 'recorded'], [RAISE]: ['Major', 'refuted']},
    ],
    [
      ['Minor', 'open'],
      'Major',
      'refuted by the judge',
      {[KEPT]: ['Minor', 'recorded'], [RAISE]: ['Major', 'refuted']},
    ],
    [
      ['Minor', 'scope-exceeded'],
      'Major',
      'refuted by the judge',
      {[KEPT]: ['Minor', 'scope-exceeded'], [RAISE]: ['Major', 'refuted']},
    ],
    [
      ['Minor', 'open'],
      'Major',
      'refuted by the requirements',
      {[KEPT]: ['Minor', 'recorded'], [RAISE]: ['Major', 'disputed']},
    ],
  ])(
    '%j, raised again as a %s that is %s',
    async ([severity, outcome], raised, ending, expected) => {
      const {context, fixed} = await raiseOver(
        {outcome, severity},
        {severity: raised},
        endings[ending]
      );

      expect(entries(context.state.findings)).toEqual(expected);
      expect(fixed).toEqual(
        Object.keys(expected).filter((id) => expected[id]?.[1] === 'fixed')
      );
      // A park's record holds what the run ends with, so a later run that
      // refutes the raise still has the carried finding.
      expect(heldRunFindings(context.state.findings).map(({id}) => id)).toEqual(
        expect.arrayContaining(
          Object.keys(expected).filter((id) => id === KEPT)
        )
      );
    }
  );

  test('stays recorded beside a raise that is a sibling in an unchanged file', async () => {
    const {context, fixed} = await raiseOver(
      {outcome: 'open'},
      {isSibling: true, severity: 'Major'}
    );

    expect(fixed).toEqual([]);
    expect(entries(context.state.findings)).toEqual({
      [KEPT]: ['Minor', 'recorded'],
      [RAISE]: ['Major', 'recorded'],
    });
  });

  test('goes with every twin an earlier park recorded once the raise is fixed', async () => {
    const carried = {...STANDING, file: 'src/own.ts'};
    const {context} = await rerun(
      [carried, {...carried, id: 'pr-review#4', severity: 'Major'}],
      {prReview: [{...raisedAgain(), severity: 'Major'}]}
    );

    expect(entries(context.state.findings)).toEqual({
      [RAISE]: ['Major', 'fixed'],
    });
    expect(context.state.leftovers).toEqual([]);
  });

  test('is gone from a run that parks after its raise is fixed', async () => {
    const {context} = await raiseOver(
      {},
      {severity: 'Major'},
      {
        waitForCi: async () => {
          throw new Error('stopped');
        },
      }
    );

    expect(entries(context.state.findings)).toEqual({
      [RAISE]: ['Major', 'fixed'],
    });
  });

  test('keeps its id from a finding the fix review adds before the judge refutes the raise', async () => {
    const id = 'pr-review-fix-review#1';
    const {context} = await raiseOver(
      {id},
      {severity: 'Major'},
      {
        ...leftToJudge,
        runFix: async () => ({...NO_FIX, isCommitted: true}),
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
