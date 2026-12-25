import {expect, test} from 'vitest';
import {runLoopFlow} from '../loop-flow.js';
import type {LoopSteps} from '../loop-flow.js';
import type {Finding} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {finding, flowContext, proveNothing} from './fix-world.js';
import {withFilesAtHead} from './head-files.js';
import {pairOf} from './pair-steps.js';
import {cleanWording} from './prose-steps.js';
import {passingSuite} from './suite-steps.js';

const isAlwaysAuthored = (): boolean => true;

// The loop with one authored Minor that the fixer declines and the judge rules
// out of model, citing `evidence`.
const refutedMinor = async (ruling: {
  evidence: string;
  reasoning: string;
}): Promise<Finding | undefined> => {
  const context = flowContext(
    withFilesAtHead(fakeEffects(), ['src/a.ts']),
    async () => {
      throw new Error('the loop never calls a model itself');
    }
  );
  const minor = finding({id: 'review#1', severity: 'Minor', source: 'review'});
  let isRaised = false;
  let commits = 0;
  const steps: LoopSteps = {
    authoredLines: () => isAlwaysAuthored,
    challengeFindings: async () => {},
    checkDirection: async () => {},
    judgeFinding: async () => {
      throw new Error('no Critical or Major to judge');
    },
    judgeMinors: async (_context, findings) =>
      findings.map((entry) => ({
        approach: '',
        decision: 'out-of-model' as const,
        finding: entry,
        ...ruling,
      })),
    readProse: cleanWording,
    recordPreexisting: proveNothing,
    repairFinalGate: async () => ({
      after: `c${commits}`,
      before: `c${commits}`,
      heldOut: [],
      isCommitted: false,
    }),
    routeAudit: () => {
      throw new Error('the loop has no routes');
    },
    runFix: async (_context, _label, findings) => {
      for (const entry of findings) {
        entry.outcome = 'recorded';
        entry.notes.push('cannot_fix: test');
      }

      commits += 1;

      return {
        after: `c${commits}`,
        before: `c${commits - 1}`,
        heldOut: [],
        isCommitted: true,
      };
    },
    runOracles: async () => '',
    runProseCheck: async () => {},
    runPrReview: async () => [],
    runReview: async () => {
      if (isRaised) return [];

      isRaised = true;
      context.state.findings.push(minor);

      return [minor];
    },
    runReviewPair: async (...args) => pairOf(steps)(...args),
    runSuite: passingSuite,
    runWorthiness: async () => {},
    waitForCi: async () => ({kind: 'green'}),
  };

  await runLoopFlow(context, steps);

  return context.state.findings.find((entry) => entry.id === 'review#1');
};

test("an out-of-model refutation keeps the evidence's file:line when the reasoning cites none", async () => {
  const refuted = await refutedMinor({
    evidence: 'the caller at src/a.ts:3 never passes it',
    reasoning: 'No caller can reach this. More detail follows.',
  });

  expect(refuted).toMatchObject({
    outcome: 'refuted',
    refutation: {by: 'Judge', reason: 'src/a.ts:3: No caller can reach this.'},
  });
});

test('an out-of-model refutation whose first sentence cites a file:line keeps it as is', async () => {
  const refuted = await refutedMinor({
    evidence: 'src/a.ts:3',
    reasoning: 'Only src/a.ts:3 calls it, with a constant. More follows.',
  });

  expect(refuted?.refutation?.reason).toBe(
    'Only src/a.ts:3 calls it, with a constant.'
  );
});
