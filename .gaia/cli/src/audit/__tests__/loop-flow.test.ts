import {describe, expect, test} from 'vitest';
import {parseAuditArguments} from '../arguments.js';
import {selectFlow} from '../audit-flow.js';
import {renderComment} from '../comment.js';
import {runDefaultFlow} from '../default-flow.js';
import {runFix} from '../fix.js';
import type {FixOutcome} from '../fix.js';
import type {MinorRuling} from '../judge-minors.js';
import {runLoopFlow, runLoopStagesAfterAcceptedPark} from '../loop-flow.js';
import type {LoopSteps} from '../loop-flow.js';
import {AuditStop} from '../model.js';
import {runProseTier} from '../prose-tier.js';
import {addFindings} from '../review.js';
import {runFlow, runStagesAfterAcceptedPark} from '../run.js';
import type {Finding, FlowContext} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

type Harness = {context: FlowContext; log: string[]; steps: LoopSteps};

type Script = {
  /** Finding ids their first fix leaves unfixed, and the outcome it gives them. */
  fixLeaves?: Record<string, Finding['outcome']>;
  /** What the judge rules on an unfixed Minor, by finding id; no ruling when absent. */
  judgeMinors?: Record<string, MinorRuling['decision']>;
  prReview?: Partial<Finding>[];
  repairsFinalGate?: boolean;
  /** Findings each review raises, by step label. */
  reviews?: Record<string, Partial<Finding>[]>;
};

const NOT_AUTHORED = 'old/b.ts';

const isAuthoredFile = (entry: Finding): boolean => entry.file !== NOT_AUTHORED;

const harness = (script: Script): Harness => {
  const log: string[] = [];
  const context = flowContext(fakeEffects(), async () => {
    throw new Error('the loop never calls a model itself');
  });
  let commits = 0;
  const leftOnce = new Set<string>();

  const raise = (source: string, partials: readonly Partial<Finding>[]) => {
    const raised = partials.map((partial, index) =>
      finding({id: `${source}#${index + 1}`, source, ...partial})
    );

    context.state.findings.push(...raised);

    return raised;
  };

  const fixOutcome = (isCommitted: boolean): FixOutcome => {
    commits += isCommitted ? 1 : 0;

    return {
      after: `c${commits}`,
      before: `c${commits - 1}`,
      heldOut: [],
      isCommitted,
    };
  };

  const steps: LoopSteps = {
    authoredLines: () => isAuthoredFile,
    challengeFindings: async () => {},
    judgeFinding: async () => ({
      approach: '',
      asked: 'refute',
      decision: 'refute',
      evidence: 'src/a.ts:3',
      reasoning: 'not reachable',
    }),
    judgeMinors: async (_context, findings) => {
      log.push(`judge minors ${findings.map((entry) => entry.id).join(',')}`);

      return findings.flatMap((entry) => {
        const decision = script.judgeMinors?.[entry.id];

        return decision === undefined ?
            []
          : [
              {
                approach: 'another way',
                decision,
                evidence: 'src/a.ts:3',
                finding: entry,
                reasoning: 'ruled.',
              },
            ];
      });
    },
    repairFinalGate: async () => {
      log.push('final gate');

      return fixOutcome(script.repairsFinalGate === true);
    },
    routeAudit: () => {
      throw new Error('the loop has no routes');
    },
    runFix: async (_context, label, findings) => {
      log.push(`fix ${label} ${findings.map((entry) => entry.id).join(',')}`);

      for (const entry of findings) {
        const left = script.fixLeaves?.[entry.id];

        entry.outcome =
          left === undefined || leftOnce.has(entry.id) ? 'fixed' : left;
        leftOnce.add(entry.id);

        // The fixer's own decline is what makes a Minor the judge's to rule on.
        if (entry.outcome === 'recorded') entry.notes.push('cannot_fix: test');
      }

      return fixOutcome(findings.length > 0);
    },
    runOracles: async () => '',
    runProseCheck: async () => {},
    runPrReview: async () => {
      log.push('pr review');

      return raise('pr-review', script.prReview ?? []);
    },
    runReview: async (_context, {step}) => {
      log.push(`review ${step}`);

      return raise(step, script.reviews?.[step] ?? []);
    },
    runWorthiness: async () => {},
    waitForCi: async () => ({kind: 'green'}),
  };

  return {context, log, steps};
};

const MINOR = {severity: 'Minor'} as const;
const MAJOR = {severity: 'Major'} as const;

const byId = (context: FlowContext, id: string): Finding | undefined =>
  context.state.findings.find((entry) => entry.id === id);

const stopOf = async (run: Harness): Promise<unknown> =>
  runLoopFlow(run.context, run.steps).then(
    () => undefined,
    (error: unknown) => error
  );

describe('selecting the full loop', () => {
  test('--loop is off unless asked for, and cannot be combined with --specialist', () => {
    expect(
      parseAuditArguments(['run', '--pr', '5', '--root', '/t'], '/x')
    ).toMatchObject({ok: true, value: {isLoop: false}});
    expect(
      parseAuditArguments(['run', '--loop', '--pr', '5', '--root', '/t'], '/x')
    ).toMatchObject({ok: true, value: {isLoop: true, isSpecialist: false}});
    expect(
      parseAuditArguments(
        ['run', '--loop', '--specialist', '--pr', '5', '--root', '/t'],
        '/x'
      )
    ).toEqual({
      message: '--loop and --specialist cannot be combined',
      ok: false,
    });
  });

  test.each([
    [{isLoop: false, isSpecialist: false, tier: 'full'}, runDefaultFlow],
    [{isLoop: false, isSpecialist: true, tier: 'full'}, runFlow],
    [{isLoop: true, isSpecialist: false, tier: 'full'}, runLoopFlow],
    [{isLoop: true, isSpecialist: false, tier: 'prose'}, runProseTier],
    [{isLoop: false, isSpecialist: false, tier: undefined}, runDefaultFlow],
  ] as const)('%o runs the flow it names', (options, flow) => {
    expect(selectFlow({...options, isAcceptedPark: false})).toBe(flow);
  });

  test('an accepted park reruns the cut stages in the flow it was asked in', () => {
    const accepted = {
      isAcceptedPark: true,
      isSpecialist: false,
      tier: 'prose',
    } as const;

    expect(selectFlow({...accepted, isLoop: false})).toBe(
      runStagesAfterAcceptedPark
    );
    expect(selectFlow({...accepted, isLoop: true})).toBe(
      runLoopStagesAfterAcceptedPark
    );
  });
});

describe('an authored Minor in the full loop', () => {
  test.each<{
    expected: Record<string, unknown>;
    /** Fix lines the run must log. */
    logged: string[];
    name: string;
    script: Script;
    target: string;
  }>([
    {
      expected: {outcome: 'fixed'},
      logged: ['fix review review#1,review#2'],
      name: 'raised by the review rides its fix',
      script: {reviews: {review: [MAJOR, MINOR]}},
      target: 'review#2',
    },
    {
      expected: {outcome: 'fixed'},
      logged: ['fix fix-review-1 fix-review-1#1'],
      name: 'raised by a fix review with one left rides the next fix',
      script: {reviews: {'fix-review-1': [MINOR], review: [MAJOR]}},
      target: 'fix-review-1#1',
    },
    {
      expected: {deferral: {criterion: 5}, outcome: 'deferred'},
      logged: [],
      name: 'raised by the last allowed fix review is deferred',
      script: {
        reviews: {
          'fix-review-1': [MAJOR],
          'fix-review-2': [MINOR],
          review: [MAJOR],
        },
      },
      target: 'fix-review-2#1',
    },
    {
      expected: {outcome: 'fixed'},
      logged: ['fix pr-review pr-review#1'],
      name: 'raised by the PR review rides its fix',
      script: {prReview: [MINOR]},
      target: 'pr-review#1',
    },
    {
      expected: {deferral: {criterion: 5}, outcome: 'deferred'},
      logged: [],
      name: "raised by the PR review's fix review is deferred",
      script: {
        prReview: [MINOR],
        reviews: {'pr-review-fix-review': [MINOR]},
      },
      target: 'pr-review-fix-review#1',
    },
    {
      expected: {deferral: {criterion: 4}, outcome: 'deferred'},
      logged: [],
      name: 'raised after the last fix round is deferred',
      script: {
        repairsFinalGate: true,
        reviews: {'final-gate-fix-review': [MINOR]},
      },
      target: 'final-gate-fix-review#1',
    },
    {
      expected: {deferral: {criterion: 3}, outcome: 'deferred'},
      logged: [],
      name: 'whose fix reaches a protected path is deferred',
      script: {
        fixLeaves: {'review#1': 'protected'},
        reviews: {review: [MINOR]},
      },
      target: 'review#1',
    },
    {
      expected: {deferral: {criterion: 1}, outcome: 'deferred'},
      logged: [],
      name: 'the fixer declined goes to the judge, who defers a rare edge',
      script: {
        fixLeaves: {'review#1': 'recorded'},
        judgeMinors: {'review#1': 'defer-edge'},
        reviews: {review: [MINOR]},
      },
      target: 'review#1',
    },
    {
      expected: {deferral: {criterion: 2}, outcome: 'deferred'},
      logged: [],
      name: 'the fixer declined goes to the judge, who defers a design decision',
      script: {
        fixLeaves: {'review#1': 'polish'},
        judgeMinors: {'review#1': 'defer-design'},
        reviews: {review: [MINOR]},
      },
      target: 'review#1',
    },
  ])('$name', async ({expected, logged, script, target}) => {
    const run = harness(script);

    await runLoopFlow(run.context, run.steps);

    expect(byId(run.context, target)).toMatchObject(expected);
    expect(run.log).toEqual(expect.arrayContaining(logged));

    expect(run.context.state.route).toBe('loop');
    expect(run.context.state.leftovers).toEqual([]);
  });

  test("the judge's out-of-model ruling refutes it", async () => {
    const run = harness({
      fixLeaves: {'review#1': 'recorded'},
      judgeMinors: {'review#1': 'out-of-model'},
      reviews: {review: [MINOR]},
    });

    await runLoopFlow(run.context, run.steps);

    expect(byId(run.context, 'review#1')).toMatchObject({
      outcome: 'refuted',
      refutation: {by: 'Judge'},
    });
  });

  test("the judge's redirect buys one more fix of it", async () => {
    const run = harness({
      fixLeaves: {'review#1': 'recorded'},
      judgeMinors: {'review#1': 'redirect'},
      reviews: {review: [MINOR]},
    });

    await runLoopFlow(run.context, run.steps);

    expect(run.log).toContain('fix judge-redirect-minors review#1');
    expect(byId(run.context, 'review#1')).toMatchObject({
      direction: 'another way',
      outcome: 'fixed',
    });
  });

  test.each([
    ['the judge gives no ruling', {}],
    ['its redirected fix fails again', {'review#1': 'redirect'} as const],
  ])('parks when %s', async (_name, judgeMinors) => {
    const run = harness({
      fixLeaves: {'review#1': 'recorded'},
      judgeMinors,
      reviews: {review: [MINOR]},
    });

    // A redirected fix that again leaves it unfixed.
    run.steps.runFix = async (_context, label, findings) => {
      for (const entry of findings) {
        entry.outcome = entry.severity === 'Minor' ? 'recorded' : 'fixed';
      }

      return {
        after: label,
        before: `${label}-before`,
        heldOut: [],
        isCommitted: findings.length > 0,
      };
    };

    const stopped = await stopOf(run);

    expect(stopped).toBeInstanceOf(AuditStop);
    expect((stopped as AuditStop).message).toMatch(
      "a finding on the pull request's own lines was neither fixed nor deferred"
    );
  });

  test('one no fixer addressed never reaches the judge, and parks', async () => {
    const run = harness({
      fixLeaves: {'review#1': 'open'},
      judgeMinors: {'review#1': 'defer-edge'},
      reviews: {review: [MINOR]},
    });

    const stopped = await stopOf(run);

    expect(run.log).toContain('judge minors ');
    expect(stopped).toBeInstanceOf(AuditStop);
    expect(byId(run.context, 'review#1')?.deferral).toBeUndefined();
  });

  test('a Minor on lines the pull request did not write keeps the default handling', async () => {
    const run = harness({
      fixLeaves: {'review#1': 'recorded'},
      reviews: {review: [{...MINOR, file: NOT_AUTHORED}]},
    });

    await runLoopFlow(run.context, run.steps);

    expect(run.log.some((line) => line.startsWith('judge minors review'))).toBe(
      false
    );
    expect(run.context.state.leftovers).toMatchObject([
      {class: 'audit-recorded', path: NOT_AUTHORED},
    ]);
    expect(byId(run.context, 'review#1')?.isAuthored).toBe(false);
  });
});

describe('the full loop in the summary comment', () => {
  test('lists a deferred finding under its own heading, never as an accepted residual', async () => {
    const run = harness({
      reviews: {
        'fix-review-1': [MAJOR],
        'fix-review-2': [MINOR],
        review: [MAJOR],
      },
    });

    await runLoopFlow(run.context, run.steps);

    const comment = renderComment({
      ...run.context.state,
      calls: [],
      head: 'a'.repeat(40),
      isSpecialistRequested: false,
      pricedCalls: [],
      reason: 'clean',
      rulings: [],
      stoppingFindings: [],
      verdict: 'clean',
      wallSeconds: 60,
    });

    expect(comment).toContain('## Deferred (tracked)');
    expect(comment).toContain(
      '<!-- gaia-debt-key: v1 class=audit-deferred path=src/a.ts line=3 -->'
    );
    expect(comment).toContain('audit=loop');
    expect(comment).toMatch(
      /gaia-audit-finding: v1 severity=Minor outcome=deferred .* authored=yes deferred=5 -->/
    );
    const residuals = comment.slice(
      comment.indexOf('<!-- gaia-audit-leftovers:start -->'),
      comment.indexOf('<!-- gaia-audit-leftovers:end -->')
    );

    expect(residuals).not.toContain('audit-deferred');
  });
});

// Runs one real fix over an authored Minor and an older one.
const fixMinors = async (isLoop: boolean) => {
  const world = newWorld({headFiles: {'src/a.ts': 'export const a = 1;\n'}});
  const effects = worldEffects(world);
  const {call, specs} = scriptedCalls([fixer(world, effects)]);
  const context = flowContext(effects, call);

  if (isLoop) context.loop = {isAuthored: isAuthoredFile};
  const raised = addFindings(context, 'review', [
    {file: 'src/a.ts', severity: 'Minor', summary: 'authored nit'},
    {file: NOT_AUTHORED, severity: 'Minor', summary: 'older nit'},
  ]);

  await runFix(context, 'round-1', raised);

  return {outcomes: raised.map((entry) => entry.outcome), specs};
};

describe("the full loop's fix round", () => {
  test('hands an authored Minor to the fixer and records the rest', async () => {
    const {outcomes, specs} = await fixMinors(true);

    expect(specs.length).toBeGreaterThan(0);
    expect(outcomes).toEqual(['fixed', 'recorded']);
  });

  test('records every Minor outside the loop', async () => {
    const {outcomes, specs} = await fixMinors(false);

    expect(specs).toEqual([]);
    expect(outcomes).toEqual(['recorded', 'recorded']);
  });
});
