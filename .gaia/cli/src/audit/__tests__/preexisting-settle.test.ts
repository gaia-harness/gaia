/** Which findings get the pre-existing check before a park, and what each flow does with one it proves. */
import {describe, expect, test, vi} from 'vitest';
import type {CheckRunner} from '../check-sandbox.js';
import {runDefaultFlow} from '../default-flow.js';
import type {FlowSteps} from '../flow-steps.js';
import {runLoopFlow} from '../loop-flow.js';
import {recordPreexisting} from '../preexisting-settle.js';
import {runProseTier} from '../prose-tier.js';
import {runFlow} from '../run.js';
import type {Finding, FlowContext} from '../state.js';
import {harness as defaultHarness} from './default-flow-harness.js';
import {
  finding,
  flowContext,
  newWorld,
  proveNothing,
  worldEffects,
} from './fix-world.js';
import type {Harness as LoopHarness} from './loop-harness.js';
import {harness as loopHarness, MINOR} from './loop-harness.js';
import type {Harness} from './run-harness.js';
import {atCap, harness, parksWith, raise} from './run-harness.js';

const SECURITY = {isSecurity: true} as const;
const CRITICAL = {severity: 'Critical'} as const;

describe('recordPreexisting', () => {
  test.each<[string, Partial<Finding>, boolean]>([
    ['an open Major', {}, true],
    ['an open Critical', CRITICAL, true],
    ['a protected Critical', {...CRITICAL, outcome: 'protected'}, true],
    ['a Major past its scope budget', {outcome: 'scope-exceeded'}, true],
    // This one does not park the run.
    ['a protected Major', {outcome: 'protected'}, false],
    ['a Minor', {severity: 'Minor'}, false],
    ['a fixed Major', {outcome: 'fixed'}, false],
    ['a Major that is not security', {isSecurity: false}, false],
    [
      'a Major marked security only for its file',
      {isFlaggedSecurity: false},
      false,
    ],
    ['a failing security test', {source: 'security-test-1'}, false],
    [
      'a discarded security test',
      {discardedTestTargets: ['review#1'], source: 'review'},
      false,
    ],
    ['a requirement conflict', {challenger: 'requirement-conflict'}, false],
  ])('%s', async (_name, overrides, isChecked) => {
    const isWorking = vi.fn<CheckRunner['isWorking']>(async () => false);
    const context = flowContext(worldEffects(newWorld()), async () => {
      throw new Error('no sandbox, so no call');
    });
    const target = finding({...SECURITY, ...overrides});
    const before = {...target};

    await expect(
      recordPreexisting(context, [target], {
        isWorking,
        run: async () => 'unclear',
      })
    ).resolves.toEqual([before]);
    expect(isWorking).toHaveBeenCalledTimes(Number(isChecked));
  });
});

test('a finding whose abandoned fix discarded a security test is not checked', async () => {
  const isWorking = vi.fn<CheckRunner['isWorking']>(async () => false);
  const context = flowContext(worldEffects(newWorld()), async () => {
    throw new Error('no sandbox, so no call');
  });
  const target = finding({...SECURITY, outcome: 'scope-exceeded'});

  context.state.findings.push(
    target,
    finding({
      ...SECURITY,
      discardedTestTargets: [target.id],
      id: 'security-test-1#1',
      outcome: 'recorded',
      source: 'security-test-1',
    })
  );

  await expect(
    recordPreexisting(context, [target], {
      isWorking,
      run: async () => 'unclear',
    })
  ).resolves.toEqual([target]);
  expect(isWorking).not.toHaveBeenCalled();
});

/** Stands in for a check that proves every security finding it is handed. */
const proveSecurity: FlowSteps['recordPreexisting'] = async (
  _context,
  findings
) => {
  const proven = findings.filter(
    (entry) =>
      entry.isSecurity &&
      (entry.outcome === 'open' || entry.outcome === 'protected')
  );

  for (const entry of proven) entry.outcome = 'recorded';

  return findings.filter((entry) => !proven.includes(entry));
};

/** A specialist run whose last review leaves a security Major for the judge. */
const atJudge = (decision: 'park' | 'redirect'): Harness =>
  harness({
    judge: {'fix-review-2#1': {decision}},
    reviews: {...atCap, 'fix-review-2': [{...SECURITY, severity: 'Major'}]},
  });

/** `run`, whose fix labelled `label` leaves its findings as `left` says. */
const leaves = (
  run: Harness,
  label: string,
  {isCommitted = false, ...left}: Partial<Finding> & {isCommitted?: boolean}
): Harness => {
  const {runFix} = run.steps;

  run.steps.runFix = async (context, fixLabel, findings, options) => {
    const outcome = await runFix(context, fixLabel, findings, options);

    if (!fixLabel.startsWith(label)) return outcome;

    for (const entry of findings) Object.assign(entry, left);

    return {...outcome, isCommitted};
  };

  return run;
};

const PROTECTED = {outcome: 'protected', severity: 'Critical'} as const;

/** A run whose `step` raises an open security Major and nothing else does. */
const raisedBy = (step: 'runWorthiness' | 'waitForCi'): Harness => {
  const run = harness({});
  const original = run.steps[step];

  run.steps[step] = async (context: FlowContext): Promise<never> => {
    raise(context, step, [{...SECURITY, severity: 'Major'}]);

    return original(context) as Promise<never>;
  };

  return run;
};

/** The redirect commits, and its fix review raises the hole again. */
const reRaise = (): Harness =>
  harness({
    judge: {'fix-review-2#1': {decision: 'redirect'}},
    reviews: {
      ...atCap,
      'fix-review-2': [{...SECURITY, severity: 'Major'}],
      'judge-redirect-security-3-fix-review': [
        {...SECURITY, severity: 'Major'},
      ],
    },
  });

describe('the specialist flow', () => {
  test.each<[string, () => Harness, RegExp]>([
    [
      'the judge parks on',
      () => atJudge('park'),
      /the judge parked a security finding/,
    ],
    [
      'a redirect cannot fix',
      () => leaves(atJudge('redirect'), 'judge-redirect', {outcome: 'open'}),
      /committed nothing/,
    ],
    [
      'only a protected path fixes',
      () => leaves(atJudge('redirect'), 'judge-redirect', PROTECTED),
      /only fix edits a protected path/,
    ],
    [
      'only a protected path fixes, after a redirect that committed',
      () =>
        leaves(atJudge('redirect'), 'judge-redirect', {
          ...PROTECTED,
          isCommitted: true,
        }),
      /only fix edits a protected path/,
    ],
    [
      'only a protected path fixes, before the judge',
      () =>
        leaves(
          harness({reviews: {review: [{...SECURITY, ...CRITICAL}]}}),
          'review',
          PROTECTED
        ),
      /only fix edits a protected path/,
    ],
    [
      'raised after the last fix',
      () => raisedBy('runWorthiness'),
      /was left open/,
    ],
    ['raised during the CI wait', () => raisedBy('waitForCi'), /was left open/],
    ['stands after its redirect', reRaise, /stands after the judge's redirect/],
  ])(
    'a security finding %s parks unless it is proven to be there before',
    async (_name, build, reason) => {
      const unproven = build();

      unproven.steps.recordPreexisting = proveNothing;
      await parksWith(unproven, reason);

      const proven = build();

      proven.steps.recordPreexisting = proveSecurity;
      await runFlow(proven.context, proven.steps);
      expect(proven.log.at(-1)).toBe('ci');
      expect(
        proven.context.state.findings
          .filter((entry) => entry.isSecurity && entry.outcome !== 'fixed')
          .map((entry) => entry.outcome)
      ).toEqual(['recorded']);
    }
  );

  test('a proven security finding does not clear another finding the judge parks on', async () => {
    const run = harness({
      judge: {
        'fix-review-2#1': {decision: 'park'},
        'fix-review-2#2': {decision: 'park', reasoning: 'a person decides'},
      },
      reviews: {
        ...atCap,
        'fix-review-2': [{...SECURITY, severity: 'Major'}, {severity: 'Major'}],
      },
    });

    run.steps.recordPreexisting = proveSecurity;

    await expect(runFlow(run.context, run.steps)).rejects.toThrow(
      'the judge parked fix-review-2#2: a person decides'
    );
  });
});

const leftOpen = () =>
  defaultHarness({
    leavesOpen: true,
    review: [{...SECURITY, severity: 'Major'}],
  });

describe('the default flow', () => {
  test('a security finding the fix left open parks before the CI wait', async () => {
    const {context, log, steps} = leftOpen();

    await expect(runDefaultFlow(context, steps)).rejects.toThrow(
      'a confirmed Major was left open'
    );
    expect(log).not.toContain('ci');
  });

  test('one that is proven to be there before is recorded, and the run ends clean', async () => {
    const {context, log, steps} = leftOpen();

    steps.recordPreexisting = proveSecurity;
    await runDefaultFlow(context, steps);

    expect(log).toContain('ci');
    expect(context.state.findings).toMatchObject([{outcome: 'recorded'}]);
    // The leftovers are published, so a security finding is never one.
    expect(context.state.leftovers).toEqual([]);
  });

  test('one raised during the CI wait is recorded too when it is proven', async () => {
    const {context, steps} = defaultHarness({});

    steps.recordPreexisting = proveSecurity;

    steps.waitForCi = async () => {
      raise(context, 'ci', [{...SECURITY, severity: 'Major'}]);

      return {kind: 'green'};
    };
    await runDefaultFlow(context, steps);

    expect(context.state.findings).toMatchObject([{outcome: 'recorded'}]);
  });
});

const HOLE = {...SECURITY, severity: 'Major'} as const;

/** A full loop whose redirect of a declined Minor raises a security Major. */
const atRedirect = (
  isCommitted: boolean,
  raisedAt: 'fix' | 'fix review'
): LoopHarness => {
  const label = 'judge-redirect-minors';
  const run = loopHarness({
    fixLeaves: {'review#1': 'recorded'},
    judgeMinors: {'review#1': 'redirect'},
    reviews: {
      review: [MINOR],
      ...(raisedAt === 'fix review' ? {[`${label}-fix-review`]: [HOLE]} : {}),
    },
  });
  const {runFix} = run.steps;

  run.steps.runFix = async (context, fixLabel, findings, options) => {
    const outcome = await runFix(context, fixLabel, findings, options);

    if (fixLabel !== label) return outcome;

    if (raisedAt === 'fix') raise(context, label, [HOLE]);

    return {...outcome, isCommitted};
  };

  return run;
};

describe('the full loop', () => {
  test.each<[string, () => LoopHarness, RegExp]>([
    [
      'left open when the redirect commits nothing',
      () => atRedirect(false, 'fix'),
      /was left open/,
    ],
    [
      'left open when the redirect commits',
      () => atRedirect(true, 'fix'),
      /was left open/,
    ],
    [
      "raised by the redirect's fix review",
      () => atRedirect(true, 'fix review'),
      /stands after the judge's redirect/,
    ],
  ])(
    'a security finding %s parks before the final gate unless it is proven to be there before',
    async (_name, build, reason) => {
      const unproven = build();

      await expect(
        runLoopFlow(unproven.context, unproven.steps)
      ).rejects.toThrow(reason);
      expect(unproven.log).not.toContain('final gate');

      const proven = build();

      proven.steps.recordPreexisting = proveSecurity;
      await runLoopFlow(proven.context, proven.steps);

      expect(proven.log).toContain('final gate');
      expect(
        proven.context.state.findings
          .filter((entry) => entry.isSecurity && entry.outcome !== 'fixed')
          .map((entry) => entry.outcome)
      ).toEqual(['recorded']);
    }
  );
});

/** A prose-tier run whose CI wait raises a security Major. */
const proseRun = (): Harness => {
  const run = raisedBy('waitForCi');

  run.context.state.tier = {
    ancestor: 'c'.repeat(40),
    isSpecialistSeed: true,
    paths: ['wiki/concepts/A.md'],
    priorFindings: [],
    reason: 'prose only',
    tier: 'prose',
  };

  return run;
};

describe('the prose tier', () => {
  test('a security finding raised during the CI wait parks unless it is proven to be there before', async () => {
    const unproven = proseRun();

    await expect(
      runProseTier(unproven.context, unproven.steps)
    ).rejects.toThrow('was left open');

    const proven = proseRun();

    proven.steps.recordPreexisting = proveSecurity;
    await runProseTier(proven.context, proven.steps);

    expect(proven.context.state.findings).toMatchObject([
      {outcome: 'recorded'},
    ]);
  });
});
