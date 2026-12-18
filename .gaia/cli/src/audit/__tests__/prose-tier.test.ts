import {describe, expect, test} from 'vitest';
import type {FixOutcome} from '../fix.js';
import type {FlowSteps} from '../flow-steps.js';
import {reportedLeftovers} from '../parked-minors.js';
import {runProseTier} from '../prose-tier.js';
import {carriedFindings} from '../record-tier-fields.js';
import {runFlow} from '../run.js';
import type {FlowContext} from '../state.js';
import {PR_BODY_FILE} from '../state.js';
import type {NarrowPlan} from '../tier.js';
import {summary} from './comment-fixtures.js';
import {fakeEffects} from './fake-effects.js';
import {flowContext} from './fix-world.js';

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
  effects: ReturnType<typeof fakeEffects>;
  log: string[];
  steps: FlowSteps;
} => {
  const log: string[] = [];
  const effects = fakeEffects();
  const context = flowContext(effects, async () => {
    throw new Error('no model call');
  });
  let proseChecks = 0;
  const steps: FlowSteps = {
    challengeFindings: async () => {},
    checkDirection: async () => {},
    judgeFinding: async () => {
      throw new Error('nothing to judge');
    },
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

  return {context, effects, log, steps};
};

// A row the worthiness step appends to the run folder's recorded file.
const recorded = (path: string, line: number): string =>
  JSON.stringify({
    fullName: 'does a thing',
    line,
    path,
    reason: 'criterion 2: asserts nothing',
    source: 'worthiness',
  });

describe('the prose tier', () => {
  test('runs the final gate, the prose check from the ancestor and CI, and no code review', async () => {
    const {context, log, steps} = harness();

    context.state.tier = plan();
    await runProseTier(context, steps);

    expect(log).toEqual(['final gate', `prose ${ANCESTOR}`, 'ci']);
    expect(context.state.reviewedHead).toBe(context.preAuditHead);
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

  test('lists each test the run folder records, a late pass’s included, keeping a carried row’s class', async () => {
    const {context, effects, steps} = harness();

    effects.files.set(
      '/run/recorded-residuals.jsonl',
      `${recorded('a.test.ts', 5)}\n${recorded('b.test.ts', 9)}\n`
    );
    context.state.tier = plan({
      leftovers: [
        {
          class: 'worthiness/fix',
          line: 5,
          path: 'a.test.ts',
          summary: 'does a thing: earlier summary',
        },
      ],
    });
    await runProseTier(context, steps);

    expect(reportedLeftovers(context.state)).toEqual([
      {
        class: 'worthiness/fix',
        line: 5,
        path: 'a.test.ts',
        summary: 'does a thing: earlier summary',
      },
      {
        class: 'worthiness/residual',
        line: 9,
        path: 'b.test.ts',
        summary: 'does a thing: criterion 2: asserts nothing',
      },
    ]);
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
