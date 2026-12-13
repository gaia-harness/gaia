import {expect, test} from 'vitest';
import type {FlowSteps} from '../flow-steps.js';
import {AuditStop} from '../model.js';
import {addFindings, runReview} from '../review.js';
import {runStagesAfterAcceptedPark} from '../run.js';
import type {Finding, FlowContext} from '../state.js';
import type {FakeEffects} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {flowContext} from './fix-world.js';

const RE_REPORT = {
  file: 'src/b.ts',
  id: 'review#4',
  severity: 'Major',
  summary: 'again',
};

const carrying = (
  outcome: Finding['outcome'],
  {isChallenged = true}: {isChallenged?: boolean} = {}
): FlowContext => {
  const context = flowContext(
    fakeEffects({
      onRun: ({args, command}) => {
        if (command === 'ls' || args.includes('diff')) return ok('');

        return args.includes('rev-parse') ?
            ok('head-1\n')
          : fail('missing', 128);
      },
    }),
    async () => {
      throw new Error('no model call expected');
    }
  );

  context.state.tier = {
    ancestor: 'a'.repeat(40),
    isSpecialistSeed: false,
    paths: ['src/b.ts'],
    priorFindings: [
      {
        ...(isChallenged ? {challenged: true} : {}),
        file: 'src/b.ts',
        id: 'review#4',
        outcome,
        severity: 'Major',
        summary: 'carried',
      },
    ],
    reason: 'delta',
    tier: 'delta',
  };

  return context;
};

test('the review event counts only the findings no earlier run carried', async () => {
  const context = carrying('fixed');
  const fresh = {file: 'src/c.ts', severity: 'Major', summary: 'new'};

  const {files} = context.effects as FakeEffects;

  files.set(
    `${context.machineryRoot}/.gaia/audit/prompts/review.md`,
    'Review it.'
  );
  context.hasRequirements = false;
  context.call = async () =>
    ({
      isOk: true,
      result: `\`\`\`json\n${JSON.stringify([RE_REPORT, fresh])}\n\`\`\``,
    }) as Awaited<ReturnType<FlowContext['call']>>;

  await expect(
    runReview(context, {label: 'Fix review', step: 'fix-review-1'}, 'a..b')
  ).resolves.toHaveLength(2);

  const logged = [...files.values()].join('');

  expect(logged).toContain('"findings":1');
  expect(logged).toContain('"Major":1');
});

test.each([
  ['fixed', true, []],
  ['scope-exceeded', true, []],
  // Left open, so no run is known to have sent it to a fix.
  ['open', true, ['review#4']],
  // The default audit fixes a Major with no challenger.
  ['fixed', false, ['review#4']],
] as const)(
  'a carried %s Major (challenged: %s) a review re-reports is challenged as %j',
  async (outcome, isChallenged, challenged) => {
    const context = carrying(outcome, {isChallenged});
    const asked: string[] = [];
    const steps = {
      challengeFindings: async (_context, findings) => {
        asked.push(...findings.map((finding) => finding.id));

        throw new AuditStop('parked', 'seen enough');
      },
      runPrReview: async (flowContext_) =>
        addFindings(flowContext_, 'pr-review', [RE_REPORT]),
    } as Partial<FlowSteps> as FlowSteps;

    await expect(runStagesAfterAcceptedPark(context, steps)).rejects.toThrow(
      'seen enough'
    );
    expect(context.state.findings.map((finding) => finding.id)).toEqual([
      'review#4',
    ]);
    expect(asked).toEqual(challenged);
  }
);
