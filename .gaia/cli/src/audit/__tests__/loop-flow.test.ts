import {describe, expect, test} from 'vitest';
import {numberStopping} from '../accept.js';
import {runStagesAfterAcceptedPark} from '../accepted-park-stages.js';
import {parseAuditArguments} from '../arguments.js';
import {selectFlow} from '../audit-flow.js';
import {AuditStop} from '../audit-stop.js';
import {renderComment} from '../comment.js';
import {runDefaultFlow} from '../default-flow.js';
import {runFix} from '../fix.js';
import {runLoopFlow, runLoopStagesAfterAcceptedPark} from '../loop-flow.js';
import {unacceptedAuthored} from '../minor-rubric.js';
import {runProseTier} from '../prose-tier.js';
import {addFindings} from '../review.js';
import {runFlow} from '../run.js';
import type {Finding, FlowContext} from '../state.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import {
  byId,
  harness,
  isAuthoredFile,
  MAJOR,
  MINOR,
  NOT_AUTHORED,
  stopOf,
} from './loop-harness.js';
import type {Harness, Script} from './loop-harness.js';

// A person's accept of `accepted`, as a park's accept file records it.
const accept = (context: FlowContext, accepted: Partial<Finding>): void => {
  const [stopping] = numberStopping([finding(accepted)]);

  context.state.everyAccept = [{finding: stopping!, reason: 'intended'}];
};

// A fixer that never addresses `id`: every retry leaves it open.
const neverAddressing = (run: Harness, id: string): Harness => {
  const firstFix = run.steps.runFix;

  run.steps.runFix = async (context, label, findings) => {
    const outcome = await firstFix(context, label, findings);
    const left = findings.find((entry) => entry.id === id);

    if (left !== undefined) left.outcome = 'open';

    return outcome;
  };

  return run;
};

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
      logged: ['fix review review#1', 'fix review-minors review#2'],
      name: "raised by the review is fixed after the round's Critical and Major, in its own fix",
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
      expected: {outcome: 'fixed'},
      logged: ['fix last-round fix-review-2#1'],
      name: 'raised by the second fix review is fixed in the last round',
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
      logged: ['fix last-round fix-review-1#1'],
      name: 'left open by the fix before the last fix review is retried in the last round',
      script: {
        fixLeaves: {'fix-review-1#1': 'open'},
        reviews: {'fix-review-1': [MINOR], review: [MAJOR]},
      },
      target: 'fix-review-1#1',
    },
    {
      expected: {outcome: 'fixed'},
      logged: ['fix review pr-review#1'],
      name: 'raised by the PR review rides the first fix',
      script: {prReview: [MINOR]},
      target: 'pr-review#1',
    },
    {
      expected: {deferral: {criterion: 5}, outcome: 'deferred'},
      logged: [],
      name: "raised by the last round's fix review is deferred",
      script: {
        reviews: {
          'fix-review-1': [MAJOR],
          'fix-review-2': [MINOR],
          'last-round-fix-review': [MINOR],
          review: [MAJOR],
        },
      },
      target: 'last-round-fix-review#1',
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
    const run = neverAddressing(
      harness({
        fixLeaves: {'review#1': 'open'},
        judgeMinors: {'review#1': 'defer-edge'},
        reviews: {review: [MINOR]},
      }),
      'review#1'
    );

    const stopped = await stopOf(run);

    expect(run.log).toContain('judge minors ');
    expect(stopped).toBeInstanceOf(AuditStop);
    expect(byId(run.context, 'review#1')?.deferral).toBeUndefined();
  });

  test('a dispute the brief does not settle goes to the judge', async () => {
    const run = harness({
      fixLeaves: {'review#1': 'recorded'},
      fixNotes: {'review#1': 'dispute: intended; brief: BRIEF-SILENT'},
      judgeMinors: {'review#1': 'defer-design'},
      reviews: {review: [MINOR]},
    });

    await runLoopFlow(run.context, run.steps);

    expect(run.log).toContain('judge minors review#1');
    expect(byId(run.context, 'review#1')).toMatchObject({
      deferral: {criterion: 2},
      outcome: 'deferred',
    });
  });

  test('a dispute the brief settles as required never reaches the judge, and parks', async () => {
    const run = neverAddressing(
      harness({
        fixLeaves: {'review#1': 'open'},
        fixNotes: {
          'review#1': 'dispute: intended; brief: BRIEF-REQUIRES: keep it',
        },
        judgeMinors: {'review#1': 'defer-design'},
        reviews: {review: [MINOR]},
      }),
      'review#1'
    );

    const stopped = await stopOf(run);

    expect(run.log).toContain('judge minors ');
    expect(stopped).toBeInstanceOf(AuditStop);
    expect(byId(run.context, 'review#1')?.deferral).toBeUndefined();
  });

  test.each<[string, Finding['outcome'], string[]]>([
    ['cannot fix', 'recorded', ['cannot_fix: too large']],
    ['calls polish', 'polish', []],
  ])(
    'one the brief requires, which a later fixer says it %s, never reaches the judge, and parks',
    async (_name, outcome, laterNotes) => {
      const run = harness({
        fixLeaves: {'review#1': outcome},
        fixNotes: {
          'review#1': 'dispute: intended; brief: BRIEF-REQUIRES: keep it',
        },
        judgeMinors: {'review#1': 'defer-design'},
        reviews: {review: [MINOR]},
      });
      const firstFix = run.steps.runFix;

      run.steps.runFix = async (context, label, findings) => {
        const fixed = await firstFix(context, label, findings);

        byId(run.context, 'review#1')?.notes.push(...laterNotes);

        return fixed;
      };

      const stopped = await stopOf(run);

      expect(run.log).toContain('judge minors ');
      expect(stopped).toBeInstanceOf(AuditStop);
      expect(byId(run.context, 'review#1')?.deferral).toBeUndefined();
    }
  );

  test('one a person accepted is never judged or deferred again', async () => {
    const run = harness({
      fixLeaves: {'review#1': 'recorded'},
      judgeMinors: {'review#1': 'redirect'},
      reviews: {review: [MINOR]},
    });
    accept(run.context, MINOR);

    await expect(stopOf(run)).resolves.toBeUndefined();
    expect(run.log.join('\n')).not.toMatch(/judge minors .*review#1/);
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

test("a Minor's abandoned fix that discarded a failing security test parks before the last round", async () => {
  const run = harness({reviews: {review: [MINOR]}});
  const {runFix: firstFix} = run.steps;

  run.steps.runFix = async (context, label, findings) => {
    if (label !== 'review') return firstFix(context, label, findings);

    run.log.push(`fix ${label} abandoned`);
    context.state.findings.push(
      finding({
        discardedTestTargets: findings.map(({id}) => id),
        id: 'held#1',
        outcome: 'recorded',
      })
    );

    return {after: 'c0', before: 'c0', heldOut: [], isCommitted: false};
  };

  const stopped = await stopOf(run);

  expect(stopped).toBeInstanceOf(AuditStop);
  expect((stopped as AuditStop).message).toMatch(
    /discarded a failing security test/
  );
  expect(run.log).toEqual([
    'review review',
    'pr review',
    'fix review abandoned',
  ]);
});

describe('an authored Critical or Major the loop leaves standing', () => {
  test('parks before the CI wait', async () => {
    const run = harness({
      fixLeaves: {'review#1': 'polish'},
      reviews: {review: [MAJOR]},
    });
    const {waitForCi} = run.steps;

    run.steps.waitForCi = async (...parameters) => {
      run.log.push('ci');

      return waitForCi(...parameters);
    };

    const stopped = await stopOf(run);

    expect(stopped).toBeInstanceOf(AuditStop);
    expect(run.log).not.toContain('ci');
  });
});

describe('the full loop in the summary comment', () => {
  test('lists a deferred finding in its own span with its criterion tag, never as an untracked residual', async () => {
    const run = harness({
      reviews: {
        'fix-review-1': [MAJOR],
        'fix-review-2': [MINOR],
        'last-round-fix-review': [MINOR],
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
      stoppingFindings: [],
      verdict: 'clean',
      wallSeconds: 60,
    });

    const deferred = comment.slice(
      comment.indexOf('<!-- gaia-audit-deferred:start -->'),
      comment.indexOf('<!-- gaia-audit-deferred:end -->')
    );

    expect(deferred).toContain(
      '- 🔵 **Minor** · a defect.<br>Would need another audit run <!-- gaia-debt-key: v1 class=audit-deferred path=src/a.ts line=3 -->'
    );
    expect(deferred).toContain('  `src/a.ts:3`');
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
const fixMinors = async ({
  isAccepted = false,
  isLoop,
}: {
  isAccepted?: boolean;
  isLoop: boolean;
}) => {
  const world = newWorld({headFiles: {'src/a.ts': 'export const a = 1;\n'}});
  const effects = worldEffects(world);
  const {call, specs} = scriptedCalls([fixer(world, effects)]);
  const context = flowContext(effects, call);

  if (isAccepted) accept(context, {severity: 'Minor', summary: 'authored nit'});

  if (isLoop) {
    context.loop = {
      isAuthored: isAuthoredFile,
      isUnacceptedAuthored: unacceptedAuthored(context, isAuthoredFile),
    };
  }

  const raised = addFindings(context, 'review', [
    {file: 'src/a.ts', severity: 'Minor', summary: 'authored nit'},
    {file: NOT_AUTHORED, severity: 'Minor', summary: 'older nit'},
  ]);

  await runFix(context, 'round-1', raised);

  return {outcomes: raised.map((entry) => entry.outcome), specs};
};

describe("the full loop's fix round", () => {
  test('hands an authored Minor to the fixer and records the rest', async () => {
    const {outcomes, specs} = await fixMinors({isLoop: true});

    expect(specs.length).toBeGreaterThan(0);
    expect(outcomes).toEqual(['fixed', 'recorded']);
  });

  test('records an authored Minor a person accepted', async () => {
    const {outcomes, specs} = await fixMinors({isAccepted: true, isLoop: true});

    expect(specs).toEqual([]);
    expect(outcomes).toEqual(['recorded', 'recorded']);
  });

  test('records every Minor off the own lines outside the loop', async () => {
    const {outcomes, specs} = await fixMinors({isLoop: false});

    expect(specs).toEqual([]);
    expect(outcomes).toEqual(['recorded', 'recorded']);
  });
});
