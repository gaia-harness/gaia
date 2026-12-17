/**
 * A defect a cut-short park left standing that the rerun's PR review raises
 * again as a Critical or Major: which entry the run ends with, by how the raise
 * ended.
 */
import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import type {FlowSteps} from '../flow-steps.js';
import type {RecordFinding} from '../record.js';
import type {Finding} from '../state.js';
import {NO_FIX, raiseOver} from './accepted-park-world.js';
import {treeWorld} from './fix-drop-world.js';
import {finding, fixer, flowContext, scriptedCalls} from './fix-world.js';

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
  }),
  'refuted by the judge': leftToJudge,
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
    // A raise that is fixed replaces the carried entry, as the more severe.
    [['Minor', 'open'], 'Major', 'fixed', {[RAISE]: ['Major', 'fixed']}],
    [['Minor', 'recorded'], 'Major', 'fixed', {[RAISE]: ['Major', 'fixed']}],
    [['Minor', 'protected'], 'Major', 'fixed', {[RAISE]: ['Major', 'fixed']}],
    [
      ['Minor', 'scope-exceeded'],
      'Major',
      'fixed',
      {[RAISE]: ['Major', 'fixed']},
    ],
    [['Minor', 'deferred'], 'Major', 'fixed', {[RAISE]: ['Major', 'fixed']}],
    [['Major', 'recorded'], 'Major', 'fixed', {[RAISE]: ['Major', 'fixed']}],
    [
      ['Major', 'recorded'],
      'Critical',
      'fixed',
      {[RAISE]: ['Critical', 'fixed']},
    ],
    [
      ['Critical', 'recorded'],
      'Major',
      'fixed',
      {[RAISE]: ['Critical', 'fixed']},
    ],
    // One still standing parks as the more severe, with no second entry.
    [['Minor', 'open'], 'Major', 'still open', {[RAISE]: ['Major', 'open']}],
    [
      ['Critical', 'recorded'],
      'Major',
      'still open',
      {[RAISE]: ['Critical', 'open']},
    ],
    // A refuted raise leaves the carried entry as it was.
    [
      ['Minor', 'open'],
      'Major',
      'refuted by the challenger',
      {[KEPT]: ['Minor', 'fixed'], [RAISE]: ['Major', 'refuted']},
    ],
    [
      ['Minor', 'recorded'],
      'Major',
      'refuted by the challenger',
      {[KEPT]: ['Minor', 'recorded'], [RAISE]: ['Major', 'refuted']},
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
      ['Critical', 'recorded'],
      'Critical',
      'refuted by the judge',
      {[KEPT]: ['Critical', 'recorded'], [RAISE]: ['Critical', 'refuted']},
    ],
    // A downgrade to Major keeps the challenger's severity; one to Minor folds
    // as a Minor raise does.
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
      {[KEPT]: ['Minor', 'fixed']},
    ],
    [
      ['Minor', 'recorded'],
      'Major',
      'downgraded to Minor',
      {[RAISE]: ['Minor', 'fixed']},
    ],
    [
      ['Minor', 'deferred'],
      'Major',
      'downgraded to Minor',
      {[KEPT]: ['Minor', 'deferred']},
    ],
    [
      ['Major', 'recorded'],
      'Major',
      'downgraded to Minor',
      {[KEPT]: ['Major', 'recorded']},
    ],
  ])(
    '%j, raised again as a %s that is %s',
    async ([severity, outcome], raised, ending, expected) => {
      const {context} = await raiseOver(
        {outcome, severity},
        {severity: raised},
        endings[ending]
      );

      expect(entries(context.state.findings)).toEqual(expected);
    }
  );

  test.each<[Entry, Finding['severity'], Finding['severity']]>([
    [['Minor', 'open'], 'Major', 'Major'],
    [['Minor', 'recorded'], 'Major', 'Major'],
    [['Minor', 'protected'], 'Critical', 'Critical'],
    [['Minor', 'scope-exceeded'], 'Major', 'Major'],
    [['Minor', 'deferred'], 'Major', 'Major'],
    [['Major', 'recorded'], 'Major', 'Major'],
    [['Critical', 'recorded'], 'Major', 'Critical'],
  ])(
    '%j, raised again as a %s sibling in an unchanged file, stays the one recorded entry, as a %s',
    async ([severity, outcome], raised, kept) => {
      const prior: Partial<RecordFinding> = {outcome, severity};
      const {context, fixed} = await raiseOver(prior, {
        isSibling: true,
        severity: raised,
      });

      expect(fixed).toEqual([]);
      expect(context.state.findings).toMatchObject([
        {id: KEPT, isSibling: true, outcome: 'recorded', severity: kept},
      ]);
      expect(context.state.leftovers).toHaveLength(1);
    }
  );

  test('comes back when the requirements contradict the raise', async () => {
    const {effects, world} = treeWorld();
    const carried = finding({id: KEPT, outcome: 'recorded', severity: 'Minor'});
    const raise = finding({replaced: carried});
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: [],
        entries: [
          {changed_paths: [], disposition: 'disputed', reason: 'not a defect'},
        ],
      }),
      () => ({result: 'BRIEF-CONTRADICTS: "Q1: allow it"'}),
    ]);
    const context = flowContext(effects, call);

    context.state.findings.push(raise);
    await runFix(context, 'round-1', [raise]);

    expect(context.state.findings.map(({outcome}) => outcome)).toEqual([
      'disputed',
      'recorded',
    ]);
  });
});
