/** A Minor off the pull request's own lines that breaks a requirement it states: fixed in the run, once a second reading of the brief agrees. */
import {describe, expect, test} from 'vitest';
import {deferralTag, deferredSection} from '../comment-deferred.js';
import {runDefaultFlow} from '../default-flow.js';
import {runFix} from '../fix.js';
import {driverDeferral, unacceptedAuthored} from '../minor-rubric.js';
import {dropReRaised} from '../re-raised-minors.js';
import {brokenRequirementTag, REASON_TAGS} from '../reason-tags.js';
import {withCarriedRequirement} from '../requirement-claim.js';
import {recheckFindings} from '../review-scope.js';
import {addFindings} from '../review.js';
import {runFlow} from '../run.js';
import type {FlowContext} from '../state.js';
import {callResult} from './challenge-fixtures.js';
import {harness as defaultHarness} from './default-flow-harness.js';
import {treeWorld} from './fix-drop-world.js';
import {commits, fixer, flowContext} from './fix-world.js';
import {breaking, contextWith, Q5, RAW} from './requirement-breaks-fixtures.js';
import type {Run} from './requirement-breaks-run.js';
import {harness as specialistHarness} from './run-harness.js';

const REQUIRED = `BRIEF-REQUIRES: "${Q5.text}"`;

/** One audit whose first review raises `raws`; only src/d.ts holds the pull request's own lines. */
const audit = async ({
  briefReply = {result: REQUIRED},
  carried,
  changes = ['src/c.ts'],
  flow,
  isDowngrading = false,
  raws,
}: Run): Promise<{
  commitCount: number;
  context: FlowContext;
  questions: number;
}> => {
  const {context, steps} =
    flow === 'default' ?
      defaultHarness({})
    : specialistHarness({route: 'specialist'});
  const {effects, world} = treeWorld();
  let questions = 0;
  let isRaised = false;

  Object.assign(
    context,
    flowContext(
      effects,
      async (spec) => {
        if (spec.kind === 'dispute') {
          questions += 1;

          return callResult(briefReply);
        }

        fixer(world, effects, {
          changes,
          entries: context.state.findings
            .filter(({outcome}) => outcome === 'open')
            .map(({file, id}) => ({
              changed_paths:
                file === 'src/c.ts' ?
                  changes.filter((path) => path !== 'src/d.ts')
                : [file],
              disposition: 'fixed',
              finding_class: `defect/${id}`,
            })),
        })(spec);

        return callResult({});
      },
      {state: context.state}
    )
  );
  context.isUnacceptedAuthored = unacceptedAuthored(
    context,
    ({file}) => file === 'src/d.ts'
  );
  context.state.requirements = [{...Q5, source: 'issue #1'}];

  if (carried !== undefined) {
    context.state.tier = {
      ancestor: 'a'.repeat(40),
      // A specialist audit narrows only from an earlier specialist one.
      isSpecialistSeed: flow === 'specialist',
      paths: [carried.file],
      priorFindings: [carried],
      reason: 'delta',
      tier: 'delta',
    };
  }

  steps.runFix = runFix;

  if (isDowngrading) {
    steps.challengeFindings = async (_context, findings) => {
      for (const found of findings) {
        found.severity = 'Minor';
        found.challenger = 'downgrade';
      }
    };
  }

  steps.runReview = async (reviewed, {step}) => {
    if (isRaised) return [];

    isRaised = true;

    return addFindings(reviewed, step, raws);
  };

  await ('runSpecialistFlow' in steps ?
    runDefaultFlow(context, steps)
  : runFlow(context, steps));

  return {commitCount: commits(world).length, context, questions};
};

describe.each(['default', 'specialist'] as const)('in the %s audit', (flow) => {
  test('a Minor off its lines that breaks a confirmed requirement is fixed', async () => {
    const {commitCount, context, questions} = await audit({
      flow,
      raws: [{...RAW, requirement: Q5}],
    });

    expect(context.state.findings[0]?.outcome).toBe('fixed');
    expect(commitCount).toBe(1);
    expect(questions).toBe(1);
    expect(context.state.leftovers).toEqual([]);
  });

  test.each([
    ['names no requirement', undefined, {}, 0],
    ['names an unknown id', {...Q5, id: 'Q6'}, {}, 0],
    [
      'gives a text the id does not have',
      {...Q5, text: 'Every page is fast.'},
      {},
      0,
    ],
    ['breaks nothing the brief states', Q5, {result: 'BRIEF-SILENT: x'}, 1],
    [
      'breaks nothing, said after a sentence on the same line',
      Q5,
      {result: 'I have to pick the verdict line.BRIEF-SILENT: x'},
      1,
    ],
    ['gets no answer from the check', Q5, {isOk: false}, 2],
  ])(
    'one that %s is only recorded',
    async (_name, requirement, briefReply, asked) => {
      const {commitCount, context, questions} = await audit({
        ...(requirement === undefined ? {} : {briefReply}),
        flow,
        raws: [{...RAW, requirement}],
      });

      expect(context.state.findings[0]?.outcome).toBe('recorded');
      expect(commitCount).toBe(0);
      expect(questions).toBe(asked);
      expect(context.state.leftovers).toMatchObject([
        {tag: REASON_TAGS.outOfScope},
      ]);
      expect(context.state.leftovers[0]?.requirement).toBeUndefined();
    }
  );

  test('a carried finding whose requirement id changed is matched by text and fixed', async () => {
    const {context} = await audit({
      carried: {
        ...RAW,
        id: 'review#9',
        outcome: 'open',
        requirement: {admitted: true, id: 'Q2', text: Q5.text},
        severity: 'Minor',
      },
      flow,
      raws: [{...RAW, id: 'review#9'}],
    });

    expect(context.state.findings).toMatchObject([
      {id: 'review#9', outcome: 'fixed', requirement: Q5},
    ]);
  });

  test('a fix past its budget is dropped, costs no other finding its own and never parks', async () => {
    const {context} = await audit({
      changes: ['src/d.ts', 'src/c.ts', 'src/e.ts'],
      flow,
      raws: [
        {...RAW, requirement: Q5},
        {...RAW, file: 'src/d.ts', summary: 'a small defect'},
      ],
    });

    expect(context.state.findings.map(({outcome}) => outcome)).toEqual([
      'scope-exceeded',
      'fixed',
    ]);
    expect(context.state.leftovers).toMatchObject([
      {requirement: Q5.text, tag: REASON_TAGS.requirementTooLarge},
    ]);
  });
});

test('a sibling in an unchanged file that breaks a requirement is fixed too', async () => {
  const {context} = await audit({
    flow: 'default',
    raws: [{...RAW, requirement: Q5, sibling: true}],
  });

  expect(context.state.findings[0]?.outcome).toBe('fixed');
});

test('a Major the challenger downgrades off its lines is checked, then fixed', async () => {
  const {context, questions} = await audit({
    flow: 'specialist',
    isDowngrading: true,
    raws: [{...RAW, requirement: Q5, severity: 'Major'}],
  });

  expect(questions).toBe(1);
  expect(context.state.findings[0]?.outcome).toBe('fixed');
});

describe('a finding carried to a later run', () => {
  test('is matched by the text of its requirement, not by its id', () => {
    const context = contextWith([
      {id: 'Q5', text: 'Every page is fast to load.'},
      {id: 'R9', text: Q5.text},
    ]);

    expect(withCarriedRequirement(context, breaking())).toMatchObject({
      admittedAs: 'requirement',
      requirement: {id: 'R9', text: Q5.text},
    });
  });

  test('loses the claim when the brief no longer states it', () => {
    const carried = withCarriedRequirement(contextWith([]), breaking());

    expect(carried.requirement).toBeUndefined();
    expect(carried.admittedAs).toBeUndefined();
  });

  test('hands its requirement to a raise of it that names none and takes its place', () => {
    const raised = breaking({
      admittedAs: undefined,
      id: 'review#2',
      raisedAt: 'head-1',
      requirement: undefined,
    });
    const prior = breaking({
      admittedAs: undefined,
      outcome: 'recorded',
      raisedAt: 'head-1',
    });
    const context = flowContext(
      treeWorld().effects,
      async () => callResult({}),
      {isUnacceptedAuthored: ({id}) => id === raised.id}
    );

    context.state.findings.push(prior, raised);
    dropReRaised(context, [raised], [prior]);

    expect(context.state.findings).toMatchObject([
      {id: 'review#2', requirement: Q5},
    ]);
  });

  test('keeps a claim the check rejected off a finding raised again', () => {
    const settled = breaking({
      admittedAs: undefined,
      isRequirementRejected: true,
      outcome: 'recorded',
      raisedAt: 'head-1',
      requirement: undefined,
    });
    const raised = breaking({
      admittedAs: undefined,
      id: 'review#2',
      raisedAt: 'head-1',
    });
    const context = flowContext(treeWorld().effects, async () =>
      callResult({})
    );

    context.state.findings.push(settled, raised);
    dropReRaised(context, [raised], [settled]);

    expect(context.state.findings).toHaveLength(1);
    expect(context.state.findings[0]?.requirement).toBeUndefined();
  });

  test('keeps the requirement and the check in the record', () => {
    const {effects} = treeWorld();
    const context = flowContext(effects, async () => callResult({}));

    context.state.findings.push(breaking());

    expect(recheckFindings(context.state.findings)).toMatchObject([
      {requirement: {admitted: true, ...Q5}},
    ]);
  });
});

test.each([1, 2] as const)(
  'a requirement break deferred under criterion %s is tagged as one',
  (criterion) => {
    expect(
      deferralTag(
        breaking({
          deferral: {by: 'judge', criterion, reason: 'r'},
          outcome: 'deferred',
        })
      )
    ).toBe(REASON_TAGS.requirementDeclined);
  }
);

test.each([
  ['protected', 'requirementOutOfReach'],
  ['scope-exceeded', 'requirementTooLarge'],
] as const)(
  'a requirement break the loop deferred while %s keeps that reason in a later run',
  (outcome, tag) => {
    const finding = breaking({outcome});
    const {effects} = treeWorld();
    const context = flowContext(effects, async () => callResult({}));
    const deferral = driverDeferral(finding, 'round');

    context.state.findings.push({
      ...finding,
      deferral,
      outcome: 'deferred',
    });

    const carried = recheckFindings(context.state.findings);

    expect(deferredSection([], carried).join('\n')).toContain(REASON_TAGS[tag]);
  }
);

test.each([
  ['its fix was too large', {outcome: 'scope-exceeded'}, 'requirementTooLarge'],
  [
    'the audit may not edit its file',
    {outcome: 'protected'},
    'requirementOutOfReach',
  ],
  ['the fixer declined it', {notes: ['cannot_fix: no']}, 'requirementDeclined'],
  [
    'a check failed on its fix',
    {notes: ['cannot_fix: gate: unit']},
    'requirementFailed',
  ],
  [
    'its round was abandoned',
    {notes: ['fix 1 was abandoned']},
    'requirementFailed',
  ],
  [
    'its claimed repair was not committed',
    {
      notes: [
        'fix 1: the fixer claimed a repair the committed tree does not show',
      ],
    },
    'requirementFailed',
  ],
  [
    'the fixer of an earlier run declined it',
    {notes: ['cannot_fix: no', 'carried from an earlier run']},
    'requirementDeclined',
  ],
  ['no fix ever took it', {outcome: 'open'}, 'requirementNotTried'],
  ['nothing fixed it', {}, 'requirementLate'],
] as const)(
  'a leftover says it breaks a requirement and that %s',
  (_name, overrides, tag) => {
    expect(
      brokenRequirementTag(
        breaking({
          outcome: 'recorded',
          ...overrides,
          notes: [...('notes' in overrides ? overrides.notes : [])],
        })
      )
    ).toBe(REASON_TAGS[tag]);
  }
);
