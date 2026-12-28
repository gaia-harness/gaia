import {describe, expect, test} from 'vitest';
import {renderComment} from '../comment.js';
import type {FixOutcome} from '../fix.js';
import type {FlowSteps} from '../flow-steps.js';
import {reportedLeftovers} from '../parked-minors.js';
import {runProseTier} from '../prose-tier.js';
import type {RecordFinding} from '../record.js';
import type {FlowContext} from '../state.js';
import type {NarrowPlan} from '../tier.js';
import {finding, summary} from './comment-fixtures.js';
import {fakeEffects} from './fake-effects.js';
import {flowContext, proveNothing} from './fix-world.js';
import {sideBySideSteps} from './side-by-side-steps.js';

const ANCESTOR = 'c'.repeat(40);

const uncommitted: FixOutcome = {
  after: 'h',
  before: 'h',
  heldOut: [],
  isCommitted: false,
};

const steps: FlowSteps = {
  ...sideBySideSteps(() => steps),
  challengeFindings: async () => {},
  checkDirection: async () => {},
  judgeFinding: async () => {
    throw new Error('nothing to judge');
  },
  recordPreexisting: proveNothing,
  repairFinalGate: async () => uncommitted,
  routeAudit: () => ({reason: 'test', route: 'specialist'}),
  runFix: async () => uncommitted,
  runOracles: async () => '',
  runProseCheck: async () => undefined,
  runPrReview: async () => [],
  runReview: async () => [],
  runWorthiness: async () => {},
  waitForCi: async () => ({kind: 'green'}),
};

const carried = {
  file: 'src/b.ts',
  id: 'review#4',
  line: 7,
  outcome: 'recorded',
  severity: 'Minor',
  summary: 'a recorded nit',
} satisfies RecordFinding;

const plan = (priorFindings: RecordFinding[]): NarrowPlan => ({
  ancestor: ANCESTOR,
  isSpecialistSeed: true,
  paths: ['wiki/concepts/A.md'],
  priorFindings,
  reason: 'prose only since ccccccccc',
  tier: 'prose',
});

const proseRun = async (
  prepare: (context: FlowContext) => void = () => {}
): Promise<{comment: string; context: FlowContext}> => {
  const context = flowContext(fakeEffects(), async () => {
    throw new Error('no model call');
  });

  context.state.tier = plan([carried]);
  prepare(context);
  await runProseTier(context, steps);

  const {everyAccept, findings, headAccepts, tier} = context.state;

  return {
    comment: renderComment(
      summary({
        ...(everyAccept === undefined ? {} : {everyAccept}),
        findings,
        headAccepts,
        leftovers: reportedLeftovers(context.state),
        tier,
        verdict: 'clean',
      })
    ),
    context,
  };
};

const occurrences = (text: string, part: string): number =>
  text.split(part).length - 1;

describe('the prose tier’s carried findings', () => {
  test('keep their row but are counted apart from the run’s own findings', async () => {
    const {comment, context} = await proseRun();

    expect(context.state.findings).toEqual([]);
    expect(context.state.leftovers).toMatchObject([
      {line: 7, path: 'src/b.ts', summary: 'a recorded nit'},
    ]);
    expect(comment).toContain('findings=0 -->');
    expect(comment).not.toContain('gaia-audit-finding:');
    expect(occurrences(comment, 'a recorded nit')).toBe(1);
  });

  test('label their row Carried, since the earlier run found them', async () => {
    const {comment} = await proseRun();

    expect(comment).toMatch(/a recorded nit\.<br>Carried · /);
  });

  test.each(['recorded', 'deferred'] as const)(
    'one left %s quotes the requirement it breaks only while the brief states it',
    async (outcome) => {
      const text = 'A failed save keeps the page.';
      const runWith = async (texts: readonly string[]) =>
        proseRun(({state}) => {
          state.requirements = texts.map((one, index) => ({
            id: `Q${index + 1}`,
            source: 'issue',
            text: one,
          }));
          state.tier = plan([
            {
              ...carried,
              outcome,
              requirement: {admitted: true, id: 'Q5', text},
            },
          ]);
        });
      const stated = await runWith([text]);
      const dropped = await runWith(['Another requirement of it.']);

      expect(stated.comment).toContain(`**Requirement:** "${text}"`);
      expect(dropped.comment).toContain('a recorded nit');
      expect(dropped.comment).not.toContain(text);
      expect(dropped.comment).not.toContain('Breaks a stated requirement');
    }
  );

  test('one a person accepted is listed once, as kept', async () => {
    const {comment, context} = await proseRun((flow) => {
      flow.state.everyAccept = [
        {
          finding: {...carried, isSecurity: false, number: 1},
          reason: 'by design',
        },
      ];
    });

    expect(context.state.leftovers).toEqual([]);
    expect(occurrences(comment, 'a recorded nit')).toBe(1);
  });

  test('one in a file this run’s security finding covers gets no public row', async () => {
    const {context} = await proseRun((flow) => {
      flow.state.findings.push(
        finding({
          file: 'src/b.ts',
          id: 'final-gate#1',
          isSecurity: true,
          outcome: 'fixed',
        })
      );
    });

    expect(context.state.leftovers).toEqual([]);
  });

  test('the leftovers no finding raised come back, one this run raised itself only once', async () => {
    const worthiness = {
      class: 'worthiness/fix',
      line: 4,
      path: 'src/b.test.ts',
      summary: 'reads the label: asserts nothing',
      test: {fullName: 'reads the label', signal: 's1'},
    };
    const unchecked = {
      class: 'audit-prose-unchecked',
      line: 0,
      path: '-',
      summary: 'the prose check failed',
    };
    const {comment, context} = await proseRun((flow) => {
      flow.state.tier = {...plan([]), leftovers: [worthiness, unchecked]};
      flow.state.leftovers.push({...unchecked});
    });

    expect(reportedLeftovers(context.state)).toEqual([unchecked, worthiness]);
    expect(comment).toContain('class=worthiness/fix path=src/b.test.ts line=4');
  });

  test('the leftovers no finding raised are held while CI runs, so an interrupt there keeps them', async () => {
    const leftover = {
      class: 'worthiness/fix',
      line: 4,
      path: 'src/b.test.ts',
      summary: 'reads the label: asserts nothing',
      test: {fullName: 'reads the label', signal: 's1'},
    };
    const held: unknown[] = [];
    const context = flowContext(fakeEffects(), async () => {
      throw new Error('no model call');
    });

    context.state.tier = {...plan([]), leftovers: [leftover]};
    await runProseTier(context, {
      ...steps,
      waitForCi: async ({state}) => {
        held.push(...reportedLeftovers(state));

        return {kind: 'green'};
      },
    });

    expect(held).toEqual([leftover]);
  });

  test.each<[string, Partial<FlowSteps>]>([
    [
      'the final gate',
      {
        repairFinalGate: async () => {
          throw new Error('stopped');
        },
      },
    ],
    [
      'CI',
      {
        waitForCi: async () => {
          throw new Error('stopped');
        },
      },
    ],
  ])(
    'the leftovers no finding raised stay for the next record when %s stops the run',
    async (_name, stopping) => {
      const leftover = {
        class: 'worthiness/fix',
        line: 4,
        path: 'src/b.test.ts',
        summary: 'reads the label: asserts nothing',
        test: {fullName: 'reads the label', signal: 's1'},
      };
      const context = flowContext(fakeEffects(), async () => {
        throw new Error('no model call');
      });

      context.state.tier = {...plan([]), leftovers: [leftover]};

      await expect(
        runProseTier(context, {...steps, ...stopping})
      ).rejects.toThrow('stopped');
      expect(reportedLeftovers(context.state)).toEqual([leftover]);
    }
  );
});
