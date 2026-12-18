import {describe, expect, test} from 'vitest';
import {confirmedFindings} from '../challenge.js';
import {checkDirection} from '../direction-check.js';
import {runFix as runRealFix} from '../fix.js';
import type {FixOutcome} from '../fix.js';
import type {FlowSteps} from '../flow-steps.js';
import type {JudgeRuling} from '../judge.js';
import {AuditStop} from '../model.js';
import {judgeStanding} from '../run-repair.js';
import {runFlow} from '../run.js';
import type {Finding, FlowContext} from '../state.js';
import {isCriticalOrMajor} from '../state.js';
import {callResult, withPrompts} from './challenge-fixtures.js';
import {fakeEffects} from './fake-effects.js';
import {
  commits as commitsMade,
  finding,
  fixer,
  flowContext,
  idle,
  newWorld,
  scriptedCalls,
  worldEffects,
  writer,
} from './fix-world.js';

type Harness = {context: FlowContext; log: string[]; steps: FlowSteps};

type Script = {
  ci?: ScriptedCi[];
  /** What the direction check's model answers; unanswered, every direction passes. */
  directionCheck?: Record<string, string>;
  /** A fix of the round-1 findings that commits nothing. */
  fixCommitsNothing?: boolean;
  /** Findings each fix holds out for the judge, by fix label. */
  heldOut?: Record<string, Partial<Finding>[]>;
  /** What the judge rules, by finding id; refute when absent. */
  judge?: Record<string, Partial<JudgeRuling>>;
  prReview?: Partial<Finding>[];
  /** Whether the final gate needed a repair commit. */
  repairsFinalGate?: boolean;
  /** Findings each review raises, by step label. */
  reviews?: Record<string, Partial<Finding>[]>;
  route?: 'light' | 'specialist';
};

type ScriptedCi =
  {findings: Partial<Finding>[]; kind: 'new-failures'} | {kind: 'green'};

const raise = (
  context: FlowContext,
  source: string,
  partials: readonly Partial<Finding>[]
): Finding[] => {
  const raised = partials.map((partial, index) =>
    finding({id: `${source}#${index + 1}`, source, ...partial})
  );

  context.state.findings.push(...raised);

  return raised;
};

const harness = (script: Script): Harness => {
  const log: string[] = [];
  const context = flowContext(withPrompts(fakeEffects()), async () => {
    if (script.directionCheck === undefined) {
      throw new Error('the bound never calls a model itself');
    }

    return callResult({structured: script.directionCheck});
  });
  const ci = [...(script.ci ?? [])];
  let commits = 0;

  const fixOutcome = (label: string, isCommitted: boolean): FixOutcome => {
    commits += isCommitted ? 1 : 0;

    return {
      after: `c${commits}`,
      before: `c${commits - 1}`,
      heldOut: raise(context, `${label}-held`, script.heldOut?.[label] ?? []),
      isCommitted,
    };
  };

  const steps: FlowSteps = {
    challengeFindings: async (_context, findings) => {
      log.push(`challenge ${findings.map((entry) => entry.id).join(',')}`);
    },
    checkDirection: async (...check) =>
      script.directionCheck === undefined ?
        undefined
      : checkDirection(...check),
    judgeFinding: async (_context, judged) => {
      log.push(`judge ${judged.id}`);

      return {
        approach: 'another way',
        asked: 'refute',
        decision: 'refute',
        evidence: 'src/a.ts:3',
        reasoning: 'not reachable',
        ...script.judge?.[judged.id],
      };
    },
    repairFinalGate: async () => {
      log.push('final gate');

      return fixOutcome('final-gate', script.repairsFinalGate === true);
    },
    routeAudit: () => ({reason: 'test', route: script.route ?? 'specialist'}),
    runFix: async (_context, label, findings, {beforeFixer} = {}) => {
      // This stub hands every finding to a fixer, so each has its direction checked.
      await beforeFixer?.(findings);
      log.push(`fix ${label}`);

      for (const entry of findings) entry.outcome = 'fixed';

      const isCommitted =
        findings.length > 0 &&
        !(label === 'review' && script.fixCommitsNothing === true);

      return fixOutcome(label, isCommitted);
    },
    runOracles: async () => {
      log.push('oracles');

      return '';
    },
    runProseCheck: async () => {},
    runPrReview: async () => {
      log.push('pr review');

      return raise(context, 'pr-review', script.prReview ?? []);
    },
    runReview: async (_context, {step}, range) => {
      log.push(`review ${step} ${range}`);

      return raise(context, step, script.reviews?.[step] ?? []);
    },
    runWorthiness: async () => {
      log.push('worthiness');
    },
    waitForCi: async () => {
      log.push('ci');

      const next = ci.shift() ?? {kind: 'green'};

      return next.kind === 'green' ?
          next
        : {findings: raise(context, 'ci', next.findings), kind: next.kind};
    },
  };

  return {context, log, steps};
};

const parksWith = async (
  {context, steps}: Harness,
  reason: RegExp | string
): Promise<void> => {
  const stopped = await runFlow(context, steps).then(
    () => undefined,
    (error: unknown) => error
  );

  expect(stopped).toBeInstanceOf(AuditStop);
  expect(stopped).toMatchObject({verdict: 'parked'});
  expect((stopped as AuditStop).message).toMatch(reason);
};

const MAJOR = {severity: 'Major'} as const;
const MINOR = {severity: 'Minor'} as const;

// The first fix is abandoned with the hole's test discarded; the PR
// review's fix round tries the Minor again and either proves it or not.
const abandoning = (
  isReproved: boolean,
  {
    prReview,
    review = MINOR,
  }: {prReview?: Partial<Finding>[]; review?: Partial<Finding>} = {}
): Harness => {
  const run = harness({prReview, reviews: {review: [review]}});
  const {runFix} = run.steps;

  run.context.isUnacceptedAuthored = () => true;

  run.steps.runFix = async (context, label, findings) => {
    if (label !== 'review' && !(label === 'pr-review' && !isReproved)) {
      if (label === 'pr-review') {
        for (const entry of context.state.findings) {
          delete entry.discardedTestTargets;
        }
      }

      return runFix(context, label, findings);
    }

    run.log.push(`fix ${label}`);

    for (const entry of findings) {
      entry.notes.push(`fix ${label === 'review' ? 1 : 2} failed: gate`);
    }

    raise(context, 'held', [
      {
        discardedTestTargets: findings.map(({id}) => id),
        outcome: 'recorded',
        severity: 'Major',
      },
    ]);

    return {after: 'c0', before: 'c0', heldOut: [], isCommitted: false};
  };

  return run;
};

const tail = ['final gate', 'oracles', 'worthiness', 'ci'];

const conflictAccept = () => ({
  finding: {...finding(), isConflict: true, number: 1},
  reason: 'R1 wins',
});

describe('the light route', () => {
  test('fixes the Minors once with no challengers, then runs the gates and CI', async () => {
    const run = harness({reviews: {review: [MINOR]}, route: 'light'});

    await runFlow(run.context, run.steps);

    expect(run.log).toEqual([
      'review review base...HEAD',
      'fix review',
      ...tail,
    ]);
    expect(run.context.state.route).toBe('light');
  });

  test('switches to specialist when the light review raises a Critical or Major', async () => {
    const run = harness({reviews: {review: [MAJOR]}, route: 'light'});

    await runFlow(run.context, run.steps);

    expect(run.context.state.route).toBe('specialist');
    expect(run.context.state.routeReason).toMatch(/switched to specialist/);
    expect(run.log).toContain('challenge review#1');
    expect(run.log).toContain('review fix-review-1 c0...c1');
  });

  test('stays light when the only Major is one a person accepted', async () => {
    const run = harness({reviews: {review: [MAJOR]}, route: 'light'});

    run.context.state.everyAccept = [
      {finding: {...finding(), number: 1}, reason: 'by design'},
    ];
    await runFlow(run.context, run.steps);

    expect(run.context.state.route).toBe('light');
    // The harness's fix marks every finding it is handed `fixed`.
    expect(run.context.state.findings[0]?.outcome).toBe('recorded');
  });

  test('switches to specialist when the only accept of a conflict was on an earlier head', async () => {
    const run = harness({reviews: {review: [MAJOR]}, route: 'light'});

    run.context.state.everyAccept = [conflictAccept()];
    run.context.state.headAccepts = [];
    await runFlow(run.context, run.steps);

    expect(run.context.state.route).toBe('specialist');
  });
});

describe('the specialist route', () => {
  test('with nothing to fix runs no fix review', async () => {
    const run = harness({});

    await runFlow(run.context, run.steps);

    expect(run.log).toEqual([
      'review review base...HEAD',
      'challenge ',
      'fix review',
      'pr review',
      'challenge ',
      ...tail,
    ]);
  });

  test('a later prose pass left one check gets a second to reread its fix', async () => {
    const run = harness({});
    const handed: number[] = [];

    run.steps.runProseCheck = async (context) => {
      const budget = context.proseBudget!;

      handed.push(budget.checksLeft);

      if (handed.length > 1) return undefined;

      budget.checksLeft = 1;

      return {after: 'c1', before: 'c0', heldOut: [], isCommitted: true};
    };

    await runFlow(run.context, run.steps);

    expect(handed).toEqual([3, 2]);
  });

  test('a sibling in an unchanged file is recorded before any challenger reads it', async () => {
    const run = harness({
      reviews: {review: [{...MAJOR, file: 'src/legacy.ts', isSibling: true}]},
    });
    const open: string[] = [];

    run.steps.challengeFindings = async (_context, findings) => {
      open.push(...confirmedFindings(findings).map((entry) => entry.id));
    };

    await runFlow(run.context, run.steps);

    expect(open).toEqual([]);
    expect(run.context.state.findings[0]?.outcome).toBe('recorded');
  });

  test('a requirement conflict a person accepted is settled before any challenger or fix reads it', async () => {
    const run = harness({reviews: {review: [MAJOR]}});
    const open: string[] = [];

    run.steps.challengeFindings = async (_context, findings) => {
      open.push(...confirmedFindings(findings).map((entry) => entry.id));
    };
    run.context.state.headAccepts = [conflictAccept()];

    await runFlow(run.context, run.steps);

    expect(open).toEqual([]);
    // The harness's fix marks every finding it is handed `fixed`.
    expect(run.context.state.findings[0]?.outcome).toBe('recorded');
  });

  test('a carried judged finding a person accepted as a requirement conflict is settled, not fixed', async () => {
    const run = harness({reviews: {review: [MAJOR]}});

    run.context.state.tier = {
      ancestor: 'a'.repeat(40),
      isSpecialistSeed: true,
      paths: ['src/a.ts'],
      priorFindings: [
        {
          challenged: true,
          file: 'src/a.ts',
          id: 'review#1',
          outcome: 'fixed',
          severity: 'Major',
          summary: 'carried',
        },
      ],
      reason: 'delta',
      tier: 'delta',
    };
    run.context.state.headAccepts = [conflictAccept()];

    await runFlow(run.context, run.steps);

    // The harness's fix marks every finding it is handed `fixed`.
    expect(run.context.state.findings[0]?.outcome).toBe('recorded');
  });

  test('a fix that commits nothing gets no fix review', async () => {
    const run = harness({fixCommitsNothing: true, reviews: {review: [MAJOR]}});

    await runFlow(run.context, run.steps);

    expect(run.log.some((line) => line.startsWith('review fix-review'))).toBe(
      false
    );
  });

  test('a clean first fix review ends the bound after one', async () => {
    const run = harness({reviews: {review: [MAJOR]}});

    await runFlow(run.context, run.steps);

    expect(
      run.log.filter((line) => line.startsWith('review fix-review'))
    ).toEqual(['review fix-review-1 c0...c1']);
    expect(run.log.some((line) => line.startsWith('judge'))).toBe(false);
  });

  test('a fixed finding a fix review reopens takes the next fix', async () => {
    const run = harness({reviews: {review: [MAJOR]}});
    const {runReview} = run.steps;

    run.steps.runReview = async (context, request, range) => {
      // What a re-report by id does to the finding this run already holds.
      if (request.step === 'fix-review-1') {
        for (const entry of context.state.findings) entry.outcome = 'open';
      }

      return runReview(context, request, range);
    };

    await runFlow(run.context, run.steps);

    expect(run.log).toContain('fix fix-review-1');
    expect(run.log).toContain('review fix-review-2 c1...c2');
  });

  test('challenges a still-open Minor a fix review raises, and no reopened finding', async () => {
    const run = harness({reviews: {review: [MAJOR, MINOR]}});
    const {runFix, runReview} = run.steps;

    run.steps.runFix = async (context, label, findings) => {
      const outcome = await runFix(context, label, findings);

      // The fix claimed for the Minor is not in the commit.
      if (label === 'review') context.state.findings[1]!.outcome = 'open';

      return outcome;
    };

    run.steps.runReview = async (context, request, range) => {
      if (request.step === 'fix-review-1') {
        const [reopened, stillOpen] = context.state.findings;

        reopened!.outcome = 'open';
        stillOpen!.severity = 'Major';
      }

      return runReview(context, request, range);
    };

    await runFlow(run.context, run.steps);

    const review = run.log.indexOf('review fix-review-1 c0...c1');

    expect(run.log[review + 1]).toBe('challenge review#2');
    expect(run.log).toContain('fix fix-review-1');
  });

  test('challenges a fixed Minor a fix review reopens and raises', async () => {
    const run = harness({reviews: {review: [MAJOR, MINOR]}});
    const {runReview} = run.steps;

    run.steps.runReview = async (context, request, range) => {
      if (request.step === 'fix-review-1') {
        const raised = context.state.findings[1]!;

        raised.outcome = 'open';
        raised.severity = 'Critical';
      }

      return runReview(context, request, range);
    };

    await runFlow(run.context, run.steps);

    const review = run.log.indexOf('review fix-review-1 c0...c1');

    expect(run.log[review + 1]).toBe('challenge review#2');
  });

  test('challenges a recorded finding a fix review reopens', async () => {
    const run = harness({reviews: {review: [MAJOR, MINOR]}});
    const {runFix, runReview} = run.steps;

    run.steps.runFix = async (context, label, findings) => {
      const outcome = await runFix(context, label, findings);

      if (label === 'review') context.state.findings[1]!.outcome = 'recorded';

      return outcome;
    };

    run.steps.runReview = async (context, request, range) => {
      // What a re-report raising it to Critical does.
      if (request.step === 'fix-review-1') {
        const raised = context.state.findings[1]!;

        raised.outcome = 'open';
        raised.severity = 'Critical';
      }

      return runReview(context, request, range);
    };

    await runFlow(run.context, run.steps);

    const review = run.log.indexOf('review fix-review-1 c0...c1');

    expect(run.log[review + 1]).toBe('challenge review#2');
  });

  test('a Major in each of two fix reviews goes to the judge at the cap', async () => {
    const run = harness({
      reviews: {
        'fix-review-1': [MAJOR],
        'fix-review-2': [MAJOR],
        review: [MAJOR],
      },
    });

    await runFlow(run.context, run.steps);

    expect(
      run.log.filter((line) => line.startsWith('review fix-review'))
    ).toEqual(['review fix-review-1 c0...c1', 'review fix-review-2 c1...c2']);
    expect(run.log).toContain('judge fix-review-2#1');
    expect(
      run.context.state.findings.find((entry) => entry.id === 'fix-review-2#1')
    ).toMatchObject({
      outcome: 'refuted',
      refutation: {by: 'Judge', reason: 'not reachable'},
    });
  });

  test('a sibling the fix reports parks with no fix or ruling of its own', async () => {
    const run = harness({
      reviews: {
        'fix-review-1': [MAJOR],
        'fix-review-2': [MAJOR],
        review: [MAJOR],
      },
    });
    const {runFix} = run.steps;
    const sent: string[] = [];

    run.steps.runFix = async (context, label, findings) => {
      sent.push(...findings.map((entry) => entry.id));
      const outcome = await runFix(context, label, findings);

      if (label === 'review') {
        raise(context, 'sibling', [MAJOR]);
      }

      return outcome;
    };

    await parksWith(run, /left open/);
    expect(sent).toEqual(['review#1', 'fix-review-1#1']);
    expect(run.log).not.toContain('judge sibling#1');
  });

  test('authored Minors take their own fix after the Major one, and those a fix review raises the next one, within the two fix reviews', async () => {
    const run = harness({
      reviews: {
        'fix-review-1': [MINOR],
        'fix-review-2': [MINOR],
        review: [MAJOR, MINOR],
      },
    });

    run.context.isUnacceptedAuthored = () => true;
    await runFlow(run.context, run.steps);

    expect(
      run.log.filter((line) => /^(?:fix|review fix-review) ?/.test(line))
    ).toEqual([
      'fix review',
      'fix review-minors',
      'review fix-review-1 c0...c2',
      'fix fix-review-1',
      'review fix-review-2 c2...c3',
      // The last fix review's own waits for the PR review's fix.
      'fix pr-review',
    ]);
  });

  test('an authored Minor the default audit left untried is fixed with the review that raises it again, and one whose fix was abandoned is not', async () => {
    const run = harness({reviews: {review: [MINOR]}});
    const fixed: string[][] = [];
    const {runFix} = run.steps;

    run.context.isUnacceptedAuthored = () => true;
    raise(run.context, 'first-review', [
      MINOR,
      {...MINOR, notes: ['fix 1 failed: the gate failed']},
    ]);

    run.steps.runFix = async (context, label, findings) => {
      fixed.push(findings.map(({id}) => id));

      return runFix(context, label, findings);
    };
    await runFlow(run.context, run.steps);

    expect(fixed[0]).toEqual(['review#1', 'first-review#1']);
  });

  describe('an authored Minor this run already tried, raised again under a new id', () => {
    const RAISED = {...MINOR, raisedAt: 'c0'};
    const notes = ['fix 1 failed: the gate failed'];

    // The default audit's fix settled the Minor this way before it escalated.
    test.each<[string, Partial<Finding>]>([
      ['abandoned', {notes}],
      ['declined', {notes: ['cannot_fix: too wide'], outcome: 'recorded'}],
      ['past its scope budget', {outcome: 'scope-exceeded'}],
      ['declined on a protected path', {outcome: 'protected'}],
    ])('%s, is not fixed again and is listed once', async (_name, settled) => {
      const run = harness({
        prReview: [RAISED],
        reviews: {review: [RAISED]},
      });

      run.context.isUnacceptedAuthored = () => true;
      run.context.isUnattendedAutonomy = true;
      raise(run.context, 'first-review', [{...RAISED, ...settled}]);
      await runFlow(run.context, run.steps);

      expect(
        run.log.filter((line) => line.startsWith('fix pr-review'))
      ).toEqual([]);
      expect(run.context.state.findings.map(({id}) => id)).toEqual([
        'first-review#1',
      ]);
    });

    test('by a fix review, is not fixed again', async () => {
      const run = harness({
        reviews: {'fix-review-1': [RAISED], review: [MAJOR, RAISED]},
      });
      const {runFix} = run.steps;

      run.context.isUnacceptedAuthored = () => true;

      run.steps.runFix = async (context, label, findings) => {
        if (label !== 'review-minors') return runFix(context, label, findings);

        for (const entry of findings) entry.notes.push(...notes);

        return {after: 'c1', before: 'c1', heldOut: [], isCommitted: false};
      };
      await runFlow(run.context, run.steps);

      expect(run.log.filter((line) => line.startsWith('fix '))).toEqual([
        'fix review',
      ]);
      expect(run.context.state.findings).toHaveLength(2);
    });

    test('is retried as the one entry while its discarded security test is unproven', async () => {
      const run = abandoning(true, {prReview: [RAISED], review: RAISED});
      const fixed: string[][] = [];
      const {runFix} = run.steps;

      run.steps.runFix = async (context, label, findings) => {
        fixed.push(findings.map(({id}) => id));

        return runFix(context, label, findings);
      };
      await runFlow(run.context, run.steps);

      expect(fixed).toEqual([['review#1'], ['review#1']]);
    });
  });

  describe('a Minor whose abandoned fix discarded a failing security test', () => {
    test('is retried by the PR review fix round, and the run goes on once that clears the test', async () => {
      const run = abandoning(true);

      await runFlow(run.context, run.steps);

      expect(run.log.filter((line) => line.startsWith('fix '))).toEqual([
        'fix review',
        'fix pr-review',
      ]);
      expect(
        run.context.state.findings.some(
          (entry) => entry.discardedTestTargets !== undefined
        )
      ).toBe(false);
    });

    test('parks when the retry fails to clear the test', async () => {
      const run = abandoning(false);

      await parksWith(run, /discarded a failing security test/);
      expect(run.log.filter((line) => line.startsWith('fix '))).toEqual([
        'fix review',
        'fix pr-review',
      ]);
    });
  });

  test('Minors off the own lines that a fix review raises are not fixed and never reviewed again', async () => {
    const run = harness({reviews: {'fix-review-1': [MINOR], review: [MAJOR]}});

    await runFlow(run.context, run.steps);

    expect(run.log.filter((line) => line.startsWith('fix '))).toEqual([
      'fix review',
    ]);
    expect(
      run.log.filter((line) => line.startsWith('review fix-review'))
    ).toHaveLength(1);
  });
});

describe('the judge', () => {
  const atCap = {
    'fix-review-1': [MAJOR],
    'fix-review-2': [MAJOR],
    review: [MAJOR],
  };

  test('a park ruling parks the audit with its reasoning', async () => {
    const run = harness({
      judge: {'fix-review-2#1': {decision: 'park', reasoning: 'a real defect'}},
      reviews: atCap,
    });

    await parksWith(run, 'the judge parked fix-review-2#1: a real defect');
    expect(run.log.some((line) => line.startsWith('fix judge-redirect'))).toBe(
      false
    );
  });

  test('a redirect fixes once with its direction and finishes clean when its fix review is clean', async () => {
    const run = harness({
      judge: {
        'fix-review-2#1': {approach: 'guard the caller', decision: 'redirect'},
      },
      reviews: atCap,
    });

    await runFlow(run.context, run.steps);

    expect(run.log).toContain('fix judge-redirect-fix-review-2-1');
    expect(run.log).toContain(
      'review judge-redirect-fix-review-2-1-fix-review c2...c3'
    );
    expect(
      run.context.state.findings.find((entry) => entry.id === 'fix-review-2#1')
        ?.direction
    ).toBe('guard the caller');
  });

  // The judge's direction drops a limit the brief states, or
  // needs a CHANGELOG edit the fixer may not make. With no check, the
  // first parks on the Major its fix review raises, the second on no commit.
  test.each([
    [
      'conflicts with a requirement',
      {
        answer: 'conflicts',
        barred: '',
        requirement: 'An unattended run never asks.',
        requirement_id: 'Q27',
        step: 'route section 6 through that question',
      },
      "the judge's direction for fix-review-2#1 conflicts with Q27: route section 6",
    ],
    [
      'needs an edit the fixer may not make',
      {
        answer: 'infeasible',
        barred: 'CHANGELOG.md',
        requirement: '',
        requirement_id: '',
        step: 'correct the 2.3.0 entry',
      },
      "the judge's direction for fix-review-2#1 needs an edit the fixer may not make (CHANGELOG.md)",
    ],
  ])(
    'a redirect whose direction %s parks before any fix of it',
    async (_name, directionCheck, reason) => {
      const run = harness({
        directionCheck,
        judge: {'fix-review-2#1': {decision: 'redirect'}},
        reviews: {
          ...atCap,
          'judge-redirect-fix-review-2-1-fix-review': [MAJOR],
        },
      });

      run.context.state.requirements = [
        {id: 'Q27', source: 'prompt', text: 'An unattended run never asks.'},
      ];

      await parksWith(run, reason);
      expect(
        run.log.some((line) => line.startsWith('fix judge-redirect'))
      ).toBe(false);
    }
  );

  test('a redirect whose fix review confirms a Major parks with no second judging', async () => {
    const run = harness({
      judge: {'fix-review-2#1': {decision: 'redirect'}},
      reviews: {
        ...atCap,
        'judge-redirect-fix-review-2-1-fix-review': [MAJOR],
      },
    });

    await parksWith(run, /stands after the judge's redirect/);
    expect(run.log.filter((line) => line.startsWith('judge'))).toHaveLength(1);
  });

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
          runFix: runRealFix,
        },
      };

      await expect(judgeStanding(flow, 'cap', 'round')).rejects.toMatchObject({
        message: "the judge's redirect for review#1 committed nothing",
        stopping: [],
        verdict: 'parked',
      });
      // The written test ran red both times, and nothing landed.
      expect(world.securityRuns).toEqual([]);
      expect(commitsMade(world)).toEqual([]);
      expect(context.state.findings).toHaveLength(2);
      expect(context.state.findings[1]).toMatchObject({outcome});
      expect(context.state.findings[1]?.discardedTestTargets).toEqual(
        discardedTestTargets
      );
    }
  );

  test('a protected Critical parks before any judging', async () => {
    const run = harness({reviews: {review: [MAJOR]}});
    const original = run.steps.runFix;

    run.steps.runFix = async (context, label, findings) => {
      const outcome = await original(context, label, findings);

      for (const entry of findings) {
        entry.outcome = 'protected';
        entry.severity = 'Critical';
      }

      return outcome;
    };

    await parksWith(run, /only fix edits a protected path/);
    expect(run.log.some((line) => line.startsWith('judge'))).toBe(false);
  });

  test('a Critical whose redirect fix turns protected parks instead of ending clean', async () => {
    const run = harness({
      judge: {'fix-review-2#1': {decision: 'redirect'}},
      reviews: atCap,
    });
    const original = run.steps.runFix;

    run.steps.runFix = async (context, label, findings) => {
      const outcome = await original(context, label, findings);

      if (label.startsWith('judge-redirect')) {
        for (const entry of findings) {
          entry.outcome = 'protected';
          entry.severity = 'Critical';
        }
      }

      return outcome;
    };

    await parksWith(run, /only fix edits a protected path/);
    expect(run.log).not.toContain(
      'review judge-redirect-fix-review-2-1-fix-review c2...c3'
    );
  });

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

  test('a finding a fix holds out goes to the judge', async () => {
    const run = harness({
      heldOut: {review: [{...MAJOR, isSecurity: true}]},
      reviews: {review: [MAJOR]},
    });

    await runFlow(run.context, run.steps);

    expect(run.log).toContain('judge review-held#1');
  });
});

describe('the PR review', () => {
  test('fixes a lone authored Minor with one fix review', async () => {
    const run = harness({prReview: [MINOR]});

    run.context.isUnacceptedAuthored = () => true;

    run.steps.repairFinalGate = async () => {
      // Raised after the last fix: recorded, never deferred or parked.
      raise(run.context, 'late', [MINOR]);

      return {after: 'c1', before: 'c1', heldOut: [], isCommitted: false};
    };
    await runFlow(run.context, run.steps);

    expect(run.log).toContain('fix pr-review');
    expect(run.log).toContain('review pr-review-fix-review c0...c1');
    expect(run.context.state.findings.map(({outcome}) => outcome)).toEqual([
      'fixed',
      'recorded',
    ]);
  });

  test('records its Minors off the own lines and PR-body findings, and fixes its Majors with one fix review', async () => {
    const run = harness({
      prReview: [MINOR, {...MAJOR, file: 'PR body'}, MAJOR],
    });

    await runFlow(run.context, run.steps);

    const outcomes = run.context.state.findings
      .filter((entry) => entry.source === 'pr-review')
      .map((entry) => entry.outcome);

    expect(outcomes).toEqual(['recorded', 'recorded', 'fixed']);
    expect(run.log).toContain('challenge pr-review#1,pr-review#3');
    expect(run.log).toContain('fix pr-review');
    expect(run.log).toContain('review pr-review-fix-review c0...c1');
  });
});

describe('after the bound', () => {
  test('a final-gate repair gets one fix review, then one worthiness pass, then CI', async () => {
    const run = harness({repairsFinalGate: true});

    await runFlow(run.context, run.steps);

    expect(run.log.slice(-6)).toEqual([
      'final gate',
      'review final-gate-fix-review c0...c1',
      'challenge ',
      'oracles',
      'worthiness',
      'ci',
    ]);
    expect(run.log.filter((line) => line === 'worthiness')).toHaveLength(1);
  });

  test('a new CI failure is fixed, reviewed once and passes on the second wait', async () => {
    const run = harness({
      ci: [
        {
          findings: [{file: 'Lint', severity: 'Critical'}],
          kind: 'new-failures',
        },
        {kind: 'green'},
      ],
    });

    await runFlow(run.context, run.steps);

    expect(run.log.slice(-5)).toEqual([
      'ci',
      'fix ci',
      'review ci-fix-review c0...c1',
      'challenge ',
      'ci',
    ]);
  });

  test('the prose check runs after the final gate from the starting head, and after a CI fix from its start', async () => {
    const run = harness({
      ci: [
        {
          findings: [{file: 'Lint', severity: 'Critical'}],
          kind: 'new-failures',
        },
        {kind: 'green'},
      ],
    });

    run.steps.runProseCheck = async (_context, since) => {
      run.log.push(`prose since ${since}`);
    };
    await runFlow(run.context, run.steps);

    expect(
      run.log.filter((entry) =>
        /^(?:final gate|prose|worthiness|ci)/u.test(entry)
      )
    ).toEqual([
      expect.stringMatching(/^final gate/u),
      'prose since head-1',
      'worthiness',
      'ci',
      'prose since c0',
      'ci',
    ]);
  });

  test("the prose check runs again over what its fix's review left committed", async () => {
    const run = harness({});

    run.steps.runProseCheck = async (_context, since) => {
      run.log.push(`prose since ${since}`);

      return since === 'head-1' ?
          {after: 'p1', before: 'p0', heldOut: [], isCommitted: true}
        : undefined;
    };
    await runFlow(run.context, run.steps);

    expect(run.log.filter((entry) => entry.startsWith('prose'))).toEqual([
      'prose since head-1',
      'prose since p1',
    ]);
  });

  test("a prose fix's commit is reviewed and judged like the final gate's repair", async () => {
    const run = harness({
      repairsFinalGate: true,
      reviews: {
        'final-gate-fix-review': [MAJOR],
        'prose-fix-review': [MAJOR],
      },
    });

    run.steps.runProseCheck = async (_context, since) =>
      since === 'head-1' ?
        {after: 'p1', before: 'p0', heldOut: [], isCommitted: true}
      : undefined;
    await runFlow(run.context, run.steps);

    expect(
      run.log.filter((entry) =>
        /^(?:review|judge) (?:final|prose)/u.test(entry)
      )
    ).toEqual([
      'review final-gate-fix-review c0...c1',
      'judge final-gate-fix-review#1',
      'review prose-fix-review p0...p1',
      'judge prose-fix-review#1',
    ]);
  });

  test('every pass of one prose check spends the same checks', async () => {
    const run = harness({});
    const budgets: unknown[] = [];

    run.steps.runProseCheck = async (context, since) => {
      budgets.push(context.proseBudget);

      return since === 'head-1' ?
          {after: 'p1', before: 'p0', heldOut: [], isCommitted: true}
        : undefined;
    };
    await runFlow(run.context, run.steps);

    expect(budgets).toHaveLength(2);
    expect(budgets[0]).toBeDefined();
    expect(budgets[1]).toBe(budgets[0]);
  });

  test('a prose check that keeps committing parks at its bound', async () => {
    const run = harness({});

    run.steps.runProseCheck = async (_context, since) => ({
      after: `${since}+`,
      before: since,
      heldOut: [],
      isCommitted: true,
    });

    await parksWith(run, 'the prose check was still fixing');
    expect(run.log).not.toContain('worthiness');
  });

  test('a park on the CI fix records that its stages were cut short', async () => {
    const run = harness({
      ci: [
        {
          findings: [{file: 'Lint', severity: 'Critical'}],
          kind: 'new-failures',
        },
      ],
      judge: {'ci-fix-review#1': {decision: 'park', reasoning: 'open hole'}},
      reviews: {'ci-fix-review': [{severity: 'Major'}]},
    });

    await parksWith(run, /the judge parked/);
    expect(run.context.state.isEveryStageRun).toBe(false);
  });

  test('CI still red after its fix parks', async () => {
    const red: ScriptedCi = {
      findings: [{file: 'Lint', severity: 'Critical'}],
      kind: 'new-failures',
    };
    const run = harness({ci: [red, red]});

    await parksWith(run, /CI red/);
    expect(run.log.filter((line) => line === 'ci')).toHaveLength(2);
  });

  test('a Minor still open at the end is recorded as a leftover, never parked', async () => {
    const run = harness({});
    const original = run.steps.runWorthiness;

    run.steps.runWorthiness = async (context) => {
      await original(context);
      raise(context, 'late', [MINOR]);
    };

    await runFlow(run.context, run.steps);

    expect(run.context.state.leftovers).toEqual([
      expect.objectContaining({class: 'audit-recorded', path: 'src/a.ts'}),
    ]);
  });

  test('a Critical or Major still open at the end parks without waiting for CI', async () => {
    const run = harness({});
    const original = run.steps.runWorthiness;

    run.steps.runWorthiness = async (context) => {
      await original(context);
      raise(context, 'late', [MAJOR]);
    };

    await parksWith(run, /left open: late#1/);
    expect(run.context.state.findings.some(isCriticalOrMajor)).toBe(true);
    expect(run.log).not.toContain('ci');
  });
});
