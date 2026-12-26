/** What a judge's redirect that commits nothing parks with, and when that park offers an accept. */
import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {judgeStanding} from '../judge-standing.js';
import type {JudgeRuling} from '../judge.js';
import {runFlow} from '../run.js';
import {
  commits,
  finding,
  fixer,
  flowContext,
  idle,
  newWorld,
  scriptedCalls,
  worldEffects,
  writer,
} from './fix-world.js';
import {atCap, harness} from './run-harness.js';

describe('a redirect that commits nothing', () => {
  test('a redirect its fixer refuses parks with the finding to accept', async () => {
    const run = harness({
      judge: {'fix-review-2#1': {decision: 'redirect'}},
      reviews: atCap,
    });
    const original = run.steps.runFix;

    run.steps.runFix = async (context, label, findings, options) => {
      const outcome = await original(context, label, findings, options);

      if (!label.startsWith('judge-redirect')) return outcome;

      for (const entry of findings) entry.outcome = 'open';

      return {...outcome, isCommitted: false};
    };

    await expect(runFlow(run.context, run.steps)).rejects.toMatchObject({
      message: "the judge's redirect for fix-review-2#1 committed nothing",
      stopping: [{id: 'fix-review-2#1'}],
    });
  });

  test('a redirect that commits nothing is still offered while an earlier fix left a security test discarded', async () => {
    const run = harness({
      judge: {'fix-review-2#1': {decision: 'redirect'}},
      reviews: atCap,
    });
    const original = run.steps.runFix;

    run.context.state.findings.push(
      finding({
        discardedTestTargets: ['review#1'],
        id: 'security-test-1#1',
        isSecurity: true,
        outcome: 'recorded',
        source: 'security-test-1',
      })
    );

    run.steps.runFix = async (context, label, findings, options) => {
      const outcome = await original(context, label, findings, options);

      if (!label.startsWith('judge-redirect')) return outcome;

      for (const entry of findings) entry.outcome = 'open';

      return {...outcome, isCommitted: false};
    };

    await expect(runFlow(run.context, run.steps)).rejects.toMatchObject({
      message: "the judge's redirect for fix-review-2#1 committed nothing",
      stopping: [{id: 'fix-review-2#1'}],
    });
  });

  test.each([
    ['discarded', 'recorded', ['review#1']],
    ['held out', 'open', undefined],
  ] as const)(
    'a redirect that commits nothing with its security test %s offers no accept',
    async (_name, outcome, discardedTestTargets) => {
      const run = harness({
        judge: {'fix-review-2#1': {decision: 'redirect'}},
        reviews: atCap,
      });
      const original = run.steps.runFix;

      run.steps.runFix = async (context, label, findings, options) => {
        const result = await original(context, label, findings, options);

        if (!label.startsWith('judge-redirect')) return result;

        for (const entry of findings) entry.outcome = 'open';

        const raised = finding({
          discardedTestTargets: discardedTestTargets && [
            ...discardedTestTargets,
          ],
          id: 'security-test-3#1',
          isSecurity: true,
          outcome,
          source: 'security-test-3',
        });

        context.state.findings.push(raised);

        return {
          ...result,
          heldOut: outcome === 'open' ? [raised] : [],
          isCommitted: false,
        };
      };

      await expect(runFlow(run.context, run.steps)).rejects.toMatchObject({
        message: "the judge's redirect for fix-review-2#1 committed nothing",
        stopping: [],
      });
    }
  );

  test.each([
    ['discarded', 'recorded', ['review#1']],
    ['held out', 'open', undefined],
  ] as const)(
    'a redirect whose real fix leaves its security test %s offers no accept',
    async (name, outcome, discardedTestTargets) => {
      const isDiscarded = name === 'discarded';
      // Red on the written test, and again after its one code fix.
      const world = newWorld({
        gate: isDiscarded ? {unit: [1, 1]} : {},
        securityRuns: [1, 1],
      });
      const effects = worldEffects(world);

      effects.files.set('/tree/apps/web/package.json', '{}');

      const declaring = fixer(world, effects, {
        behaviors: [{behavior: 'only owners read', kind: 'access'}],
        // A held-out fix edits nothing; a discarded one is reset at the gate.
        ...(isDiscarded ?
          {}
        : {
            changes: [],
            entries: [{disposition: 'cannot_fix', reason: 'no safe repair'}],
          }),
      });
      const writing = writer(world, effects, {
        file: 'apps/web/app/routes/x.test.ts',
        status: 'written',
      });
      const {call} = scriptedCalls(
        isDiscarded ?
          [declaring, writing, fixer(world, effects), fixer(world, effects)]
        : [declaring, idle, writing, idle]
      );
      const context = flowContext(effects, call);
      const target = finding({challenger: 'stands'});

      context.state.findings.push(target);

      const flow = {
        context,
        heldOut: [],
        steps: {
          ...harness({}).steps,
          judgeFinding: async (): Promise<JudgeRuling> => ({
            approach: 'another way',
            asked: 'redirect',
            decision: 'redirect',
            evidence: 'src/a.ts:3',
            reasoning: 'repair it another way',
          }),
          runFix,
        },
      };

      await expect(judgeStanding(flow, 'cap', 'round')).rejects.toMatchObject({
        message: "the judge's redirect for review#1 committed nothing",
        stopping: [],
        verdict: 'parked',
      });
      // The written test ran red both times, and nothing landed.
      expect(world.securityRuns).toEqual([]);
      expect(commits(world)).toEqual([]);
      expect(context.state.findings).toHaveLength(2);
      expect(context.state.findings[1]).toMatchObject({outcome});
      expect(context.state.findings[1]?.discardedTestTargets).toEqual(
        discardedTestTargets
      );
    }
  );

  test('a Critical whose redirect is refused over a protected path parks with that reason, to accept', async () => {
    const run = harness({
      judge: {'fix-review-2#1': {decision: 'redirect'}},
      reviews: atCap,
    });
    const original = run.steps.runFix;

    run.steps.runFix = async (context, label, findings, options) => {
      const outcome = await original(context, label, findings, options);

      if (!label.startsWith('judge-redirect')) return outcome;

      for (const entry of findings) {
        entry.outcome = 'protected';
        entry.severity = 'Critical';
      }

      return {...outcome, isCommitted: false};
    };

    await expect(runFlow(run.context, run.steps)).rejects.toMatchObject({
      message: expect.stringContaining(
        'only fix edits a protected path'
      ) as string,
      stopping: [{id: 'fix-review-2#1'}],
    });
  });
});
