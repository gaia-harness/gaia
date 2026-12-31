import {describe, expect, test} from 'vitest';
import type {FixOutcome} from '../fix.js';
import type {FlowSteps} from '../flow-steps.js';
import {runProseTier} from '../prose-tier.js';
import {carriedFindings} from '../record-tier-fields.js';
import {runFlow} from '../run.js';
import type {FlowContext} from '../state.js';
import {PR_BODY_FILE} from '../state.js';
import type {NarrowPlan} from '../tier.js';
import {weakTestTargets} from '../weak-tests.js';
import {runWorthiness} from '../worthiness-pass.js';
import type {RouteElement} from '../worthiness-route.js';
import {summary} from './comment-fixtures.js';
import {fakeEffects} from './fake-effects.js';
import {flowContext, proveNothing} from './fix-world.js';
import {sideBySideSteps} from './side-by-side-steps.js';
import {element, setup} from './worthiness-flow-world.js';

const ANCESTOR = 'c'.repeat(40);

const plan = (overrides: Partial<NarrowPlan> = {}): NarrowPlan => ({
  ancestor: ANCESTOR,
  isSpecialistSeed: true,
  paths: ['wiki/concepts/A.md'],
  priorFindings: [],
  reason: 'prose only since ccccccccc',
  tier: 'prose',
  ...overrides,
});

const uncommitted: FixOutcome = {
  after: 'h',
  before: 'h',
  heldOut: [],
  isCommitted: false,
};

const harness = ({proseCommits = false}: {proseCommits?: boolean} = {}): {
  context: FlowContext;
  log: string[];
  steps: FlowSteps;
} => {
  const log: string[] = [];
  const context = flowContext(fakeEffects(), async () => {
    throw new Error('no model call');
  });
  let proseChecks = 0;
  const steps: FlowSteps = {
    ...sideBySideSteps(() => steps),
    challengeFindings: async () => {},
    checkDirection: async () => {},
    judgeFinding: async () => {
      throw new Error('nothing to judge');
    },
    recordPreexisting: proveNothing,
    repairFinalGate: async () => {
      log.push('final gate');

      return uncommitted;
    },
    routeAudit: () => ({reason: 'test', route: 'specialist'}),
    runFix: async () => uncommitted,
    runOracles: async () => '',
    runProseCheck: async (_context, from) => {
      log.push(`prose ${from}`);
      proseChecks += 1;

      return proseCommits && proseChecks === 1 ?
          {after: 'p1', before: 'p0', heldOut: [], isCommitted: true}
        : undefined;
    },
    runPrReview: async () => {
      log.push('pr review');

      return [];
    },
    runReview: async (_context, {step}, range) => {
      log.push(`review ${step} ${range}`);

      return [];
    },
    runWorthiness: async () => {},
    waitForCi: async () => {
      log.push('ci');

      return {kind: 'green'};
    },
  };

  return {context, log, steps};
};

describe('the prose tier', () => {
  test('runs the final gate, the prose check from the ancestor and CI, and no code review', async () => {
    const {context, log, steps} = harness();

    context.state.tier = plan();
    await runProseTier(context, steps);

    expect(log).toEqual(['final gate', `prose ${ANCESTOR}`, 'ci']);
    expect(context.state.reviewedHead).toBe(context.preAuditHead);
  });

  test('a weak test a fix tightened is recorded as not judged before the CI wait', async () => {
    const weak = element('settled', {
      artifact: 'passes with the code broken',
      authored: true,
      verdict: 'fix',
    });
    const judge = setup({routes: [[element('evaluate')]]});
    const {steps} = harness();
    const context: FlowContext = {
      ...judge.context,
      isUnacceptedAuthored: () => true,
      preAuditHead: ANCESTOR,
    };
    let verbsAtCi: string[] = [];

    judge.effects.files.set(
      '/machinery/.gaia/scripts/audit-fix-verify-tests-lib.sh',
      'weak-test-lost'
    );
    context.state.firstRoute = [weak as RouteElement];
    context.state.tier = plan();
    await runProseTier(context, {
      ...steps,
      runProseCheck: async () => {
        for (const found of weakTestTargets(context)) found.outcome = 'fixed';

        return undefined;
      },
      runWorthiness,
      waitForCi: async () => {
        verbsAtCi = [...judge.verbs];

        return {kind: 'green'};
      },
    });

    expect(verbsAtCi).toContain('record');
    expect(judge.calls).toEqual([]);
    expect(context.state.findings).toMatchObject([
      {outcome: 'fixed', testName: 'does a thing'},
    ]);
  });

  test('a prose fix takes a fix review, as any fix does', async () => {
    const {context, log, steps} = harness({proseCommits: true});

    context.state.tier = plan();
    await runProseTier(context, steps);

    expect(log).toContain('review prose-fix-review p0...p1');
  });

  test('lists a code finding the earlier run left standing as left in the code', async () => {
    const {context, steps} = harness();

    context.state.tier = plan({
      priorFindings: [
        {
          file: 'src/b.ts',
          id: 'review#4',
          line: 7,
          outcome: 'recorded',
          severity: 'Minor',
          summary: 'a recorded nit',
        },
        {
          deferral: {by: 'driver', criterion: 5},
          file: 'src/c.ts',
          id: 'review#5',
          line: 2,
          outcome: 'deferred',
          severity: 'Minor',
          summary: 'a deferred nit',
        },
        {
          file: PR_BODY_FILE,
          id: 'pr-review#1',
          outcome: 'recorded',
          severity: 'Minor',
          summary: 'a description nit',
        },
      ],
    });
    await runProseTier(context, steps);

    expect(context.state.leftovers).toMatchObject([
      {line: 7, path: 'src/b.ts', summary: 'a recorded nit'},
    ]);
    expect(context.state.findings).toEqual([]);
  });

  test('keeps a carried finding’s challenge, and an earlier accept still settles it', async () => {
    const {context, steps} = harness();
    const prior = {
      challenged: true,
      file: 'docs/guide.md',
      id: 'review#6',
      line: 3,
      outcome: 'scope-exceeded',
      severity: 'Major',
      summary: 'the guide names the old flag',
    } as const;

    context.state.tier = plan({priorFindings: [prior]});
    context.state.everyAccept = [
      {
        finding: {...prior, isSecurity: false, number: 1},
        reason: 'by design',
      },
    ];
    await runProseTier(context, steps);

    expect(
      carriedFindings(
        summary({
          findings: context.state.findings,
          tier: context.state.tier,
        })
      )[0]?.challenged
    ).toBe(true);
    expect(context.state.leftovers).toEqual([]);
  });

  test('refuses a plan that is not the prose tier', async () => {
    const {context, steps} = harness();

    context.state.tier = plan({tier: 'delta'});

    await expect(runProseTier(context, steps)).rejects.toThrow(
      'the plan is not the prose tier'
    );
  });
});

describe('the specialist flow on a delta', () => {
  test('reviews the changes since the ancestor and records the head it read', async () => {
    const {context, log, steps} = harness();

    context.state.tier = plan({tier: 'delta'});
    await runFlow(context, steps);

    expect(log[0]).toBe(`review review ${ANCESTOR}..HEAD`);
    expect(context.state.reviewedHead).toBe(context.preAuditHead);
  });
});
