import {describe, expect, test} from 'vitest';
import path from 'node:path';
import {numberStopping} from '../accept.js';
import {runStagesAfterAcceptedPark} from '../accepted-park-stages.js';
import {AuditStop} from '../audit-stop.js';
import {FixAbandoned} from '../fix-abandoned.js';
import {routeUnfixable} from '../fix-routing.js';
import type {FixOutcome} from '../fix.js';
import type {MinorRuling} from '../judge-minors.js';
import {runLoopFlow, runLoopStagesAfterAcceptedPark} from '../loop-flow.js';
import type {LoopSteps} from '../loop-flow.js';
import {recordDirectory} from '../record.js';
import type {AuditRecord} from '../record.js';
import type {Finding, FlowContext} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {finding, flowContext, proveNothing} from './fix-world.js';
import {sideBySideSteps} from './side-by-side-steps.js';

type Harness = {context: FlowContext; log: string[]; steps: LoopSteps};

type Script = {
  /** Finding ids their first fix leaves unfixed, and the outcome it gives them. */
  fixLeaves?: Record<string, Finding['outcome']>;
  /** What the judge rules on an unfixed Minor, by finding id; no ruling when absent. */
  judgeMinors?: Record<string, MinorRuling['decision']>;
  repairsFinalGate?: boolean;
  /** Findings each review raises, by step label. */
  reviews?: Record<string, Partial<Finding>[]>;
};

// Every finding is on the pull request's own lines.
const isEveryFindingAuthored = (): boolean => true;
const isNoFindingAuthored = (): boolean => false;

const harness = (script: Script): Harness => {
  const log: string[] = [];
  const context = flowContext(fakeEffects(), async () => {
    throw new Error('the loop never calls a model itself');
  });
  let commits = 0;
  const leftOnce = new Set<string>();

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
    ...sideBySideSteps(() => steps),
    authoredLines: () => isEveryFindingAuthored,
    challengeFindings: async () => {},
    checkDirection: async () => {},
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
                fixFiles: ['src/b.ts'],
                reasoning: 'ruled.',
              },
            ];
      });
    },
    recordPreexisting: proveNothing,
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

        if (left !== undefined && entry.outcome === left) {
          entry.notes.push('cannot_fix: test');
        }
      }

      return fixOutcome(findings.length > 0);
    },
    runOracles: async () => '',
    runProseCheck: async () => {},
    runPrReview: async () => {
      log.push('pr review');

      return [];
    },
    runReview: async (_context, {step}) => {
      log.push(`review ${step}`);

      const raised = (script.reviews?.[step] ?? []).map((partial, index) =>
        finding({id: `${step}#${index + 1}`, source: step, ...partial})
      );

      context.state.findings.push(...raised);

      return raised;
    },
    runWorthiness: async () => {},
    waitForCi: async () => ({kind: 'green'}),
  };

  return {context, log, steps};
};

const MINOR = {severity: 'Minor'} as const;
const RAISED_CATEGORY = 'robustness';
const MAJOR = {severity: 'Major'} as const;

const ENFORCED = '.gaia/scripts/enforced.sh';
const OUTSIDE = '/elsewhere/outside.ts';

const byId = (context: FlowContext, id: string): Finding | undefined =>
  context.state.findings.find((entry) => entry.id === id);

const stopOf = async (run: Harness): Promise<unknown> =>
  runLoopFlow(run.context, run.steps).then(
    () => undefined,
    (error: unknown) => error
  );

// The real routing ahead of the fixer, as `runFix` runs it.
const routedHarness = (): Harness => {
  const run = harness({
    reviews: {
      review: [
        {...MINOR, file: ENFORCED},
        {...MINOR, file: OUTSIDE},
      ],
    },
  });
  const {runFix} = run.steps;

  run.steps.runFix = async (context, label, findings) =>
    runFix(context, label, routeUnfixable(context, findings, [ENFORCED]));

  return run;
};

describe('an authored Minor whose own file no fixer may edit', () => {
  test('is deferred by the driver under criterion 3, never judged', async () => {
    const run = routedHarness();

    await runLoopFlow(run.context, run.steps);

    for (const id of ['review#1', 'review#2']) {
      expect(byId(run.context, id)).toMatchObject({
        deferral: {by: 'driver', criterion: 3},
        outcome: 'deferred',
      });
    }

    expect(run.log).not.toContainEqual(
      expect.stringMatching(/^judge minors .*review#/)
    );
    expect(run.context.state.leftovers).toEqual([]);
  });

  test('outside the loop, keeps only the cannot_fix note', () => {
    const context = flowContext(fakeEffects(), async () => {
      throw new Error('no model call expected');
    });
    const routed = [
      finding({...MINOR, file: ENFORCED}),
      finding({...MINOR, file: OUTSIDE, id: 'review#2'}),
    ];

    expect(routeUnfixable(context, routed, [ENFORCED])).toEqual([]);
    expect(routed.map(({notes, outcome}) => ({notes, outcome}))).toEqual([
      {
        notes: [
          `cannot_fix: ${ENFORCED} is on the fix verifier's enforcement list, which no fixer may edit`,
        ],
        outcome: 'recorded',
      },
      {
        notes: [
          'cannot_fix: its file is outside the repository, which no fixer may edit',
        ],
        outcome: 'recorded',
      },
    ]);
  });
});

describe('a fix review with another fix left', () => {
  test("retries an authored Minor an earlier fix left open with that review's own", async () => {
    const run = harness({
      fixLeaves: {'review#2': 'open'},
      reviews: {'fix-review-1': [MINOR], review: [MAJOR, MINOR]},
    });

    await runLoopFlow(run.context, run.steps);

    expect(run.log).toContain('fix fix-review-1 review#2,fix-review-1#1');
    expect(byId(run.context, 'review#2')?.outcome).toBe('fixed');
  });

  test('leaves an authored Minor an earlier fix left open to the last round when that review raises nothing', async () => {
    const run = harness({
      fixLeaves: {'review#2': 'open'},
      reviews: {review: [MAJOR, MINOR]},
    });

    await runLoopFlow(run.context, run.steps);

    expect(run.log).toContain('fix last-round review#2');
    expect(byId(run.context, 'review#2')?.outcome).toBe('fixed');
  });
});

describe('after the last fix round', () => {
  test('a fixed authored Minor the final-gate fix review reopens is deferred under criterion 4', async () => {
    const run = harness({repairsFinalGate: true, reviews: {review: [MINOR]}});
    const {runReview} = run.steps;

    // The fix review re-reports the fixed Minor, which reopens it.
    run.steps.runReview = async (context, options, range) => {
      if (options.step !== 'final-gate-fix-review') {
        return runReview(context, options, range);
      }

      const reopened = byId(run.context, 'review#1')!;

      reopened.outcome = 'open';
      reopened.notes.push('re-reported after its fix');

      return [reopened];
    };

    await runLoopFlow(run.context, run.steps);

    expect(byId(run.context, 'review#1')).toMatchObject({
      deferral: {by: 'driver', criterion: 4},
      outcome: 'deferred',
    });
    expect(run.context.state.leftovers).toEqual([]);
  });

  test('an authored Minor the last round left standing parks before the final gate', async () => {
    const run = harness({
      fixLeaves: {'review#1': 'recorded'},
      reviews: {review: [MINOR]},
    });

    const stopped = await stopOf(run);

    expect(stopped).toBeInstanceOf(AuditStop);
    expect((stopped as AuditStop).message).toMatch(
      "a finding on the pull request's own lines was neither fixed nor deferred"
    );
    expect(run.log).not.toContain('final gate');
    // The stages it cut short run again once a person accepts it.
    expect(run.context.state.isEveryStageRun).not.toBe(true);
  });
});

describe("a judge's redirect", () => {
  test('of a Minor whose redirected fix goes past its scope budget defers it under criterion 3', async () => {
    const run = harness({
      fixLeaves: {'review#1': 'recorded'},
      judgeMinors: {'review#1': 'redirect'},
      reviews: {review: [MINOR]},
    });
    const {runFix} = run.steps;

    run.steps.runFix = async (context, label, findings) => {
      if (label !== 'judge-redirect-minors') {
        return runFix(context, label, findings);
      }

      for (const entry of findings) entry.outcome = 'scope-exceeded';

      return {after: 'r1', before: 'r0', heldOut: [], isCommitted: false};
    };

    await expect(stopOf(run)).resolves.toBeUndefined();
    expect(byId(run.context, 'review#1')).toMatchObject({
      deferral: {by: 'driver', criterion: 3},
      fixFiles: ['src/b.ts'],
      outcome: 'deferred',
    });
  });

  test('after the last fix round defers the authored Minor its fix review raises under criterion 4', async () => {
    const run = harness({
      repairsFinalGate: true,
      reviews: {'final-gate-fix-review': [MAJOR], 'redirect-review': [MINOR]},
    });
    const {runReview} = run.steps;

    run.steps.judgeFinding = async () => ({
      approach: 'another way',
      asked: 'refute',
      decision: 'redirect',
      evidence: '',
      fixFiles: ['src/c.ts'],
      reasoning: 'redirected.',
    });
    // The redirect's own fix review raises an authored Minor.
    run.steps.runReview = async (context, options, range) =>
      runReview(
        context,
        options.step.startsWith('judge-redirect-') ?
          {...options, step: 'redirect-review'}
        : options,
        range
      );

    await expect(stopOf(run)).resolves.toBeUndefined();
    expect(byId(run.context, 'final-gate-fix-review#1')).toMatchObject({
      fixFiles: ['src/c.ts'],
    });
    expect(byId(run.context, 'redirect-review#1')).toMatchObject({
      deferral: {by: 'driver', criterion: 4},
      outcome: 'deferred',
    });
  });
});

const PARKED_HEAD = 'a'.repeat(40);

// The record a parked run left at the head the rerun audits.
const parkedRecord = (
  findings: NonNullable<AuditRecord['findings']>
): AuditRecord => ({
  audit_folder: '/audit',
  base: 'base',
  driver: 'driver',
  findings,
  head: PARKED_HEAD,
  pr: 7,
  reason: 'parked',
  route: 'loop',
  route_reason: 'the full review-and-fix loop was asked for (--loop)',
  schema: 1,
  verdict: 'parked',
  written_at: '2026-12-16T00:00:00.000Z',
});

const writeParkedRecord = (
  run: Harness,
  findings: NonNullable<AuditRecord['findings']>
): void => {
  run.context.effects.writeFile(
    path.join(
      recordDirectory(run.context.mainRoot),
      `record-${PARKED_HEAD}.json`
    ),
    JSON.stringify(parkedRecord(findings))
  );
};

// The fixes `isAbandoned` picks go past their budget and do not separate.
const abandonWhen = (
  run: Harness,
  isAbandoned: (label: string, findings: readonly Finding[]) => boolean,
  head: string
): void => {
  const {runFix} = run.steps;

  run.steps.runFix = async (context, label, findings) => {
    if (!isAbandoned(label, findings)) return runFix(context, label, findings);

    run.log.push(`abandon ${label}`);

    return {
      abandoned: new FixAbandoned('fix budget', 'past its budget'),
      after: head,
      before: head,
      heldOut: [],
      isCommitted: false,
    };
  };
};

describe('a round with a Critical or Major and an authored Minor', () => {
  test("an abandoned fix of the Minor keeps the Major's fix and the bound going", async () => {
    const run = harness({reviews: {review: [MAJOR, MINOR]}});

    abandonWhen(
      run,
      (_label, findings) =>
        findings.some((entry) => entry.severity === 'Minor'),
      'c1'
    );
    await stopOf(run);

    expect(run.log.slice(0, 5)).toEqual([
      'review review',
      'pr review',
      'fix review review#1',
      'abandon review-minors',
      'review fix-review-1',
    ]);
    expect(byId(run.context, 'review#1')?.outcome).toBe('fixed');
  });

  test('an abandoned fix of the Major leaves the Minor for a later round', async () => {
    const run = harness({reviews: {review: [MAJOR, MINOR]}});

    abandonWhen(run, (label) => label === 'review', 'c0');
    await stopOf(run);

    expect(run.log).not.toContain('fix review-minors review#2');
    expect(run.log).not.toContain('review fix-review-1');
    expect(run.log).toContain('fix last-round review#2');
  });
});

describe("an accepted park's rerun in the full loop", () => {
  test('fixes the authored Minors the parked run left unfixed, never one a person accepted', async () => {
    const run = harness({});
    const accepted = finding({
      ...MINOR,
      id: 'review#3',
      outcome: 'recorded',
      summary: 'accepted',
    });

    run.context.preAuditHead = PARKED_HEAD;
    run.context.state.everyAccept = [
      {finding: numberStopping([accepted])[0]!, reason: 'intended'},
    ];
    writeParkedRecord(run, [
      {
        file: 'src/a.ts',
        id: 'review#1',
        line: 3,
        outcome: 'open',
        severity: 'Major',
        summary: 'the park',
      },
      {
        file: 'src/a.ts',
        id: 'review#2',
        line: 3,
        outcome: 'recorded',
        severity: 'Minor',
        summary: 'left unfixed',
      },
      {
        file: 'src/a.ts',
        id: 'review#3',
        line: 3,
        outcome: 'recorded',
        severity: 'Minor',
        summary: 'accepted',
      },
    ]);

    await runLoopStagesAfterAcceptedPark(run.context, run.steps);

    expect(run.log).toContain('fix pr-review review#2');
    expect(byId(run.context, 'review#2')?.outcome).toBe('fixed');
    expect(byId(run.context, 'review#1')).toBeUndefined();
    expect(byId(run.context, 'review#3')).toBeUndefined();
  });

  test("hands the fixer a carried Minor's failure scenario, category and earlier fixer notes", async () => {
    const run = harness({});
    const handed: Finding[] = [];
    const {runFix} = run.steps;

    run.steps.runFix = async (context, label, findings) => {
      handed.push(
        ...findings.map((entry) => ({...entry, notes: [...entry.notes]}))
      );

      return runFix(context, label, findings);
    };
    run.context.preAuditHead = PARKED_HEAD;
    writeParkedRecord(run, [
      {
        category: 'robustness',
        failure_scenario: 'an empty list throws',
        file: 'src/a.ts',
        id: 'review#2',
        line: 3,
        notes: ['cannot_fix: needs a schema change'],
        outcome: 'recorded',
        question: 'may the schema change?',
        severity: 'Minor',
        summary: 'left unfixed',
      },
    ]);

    await runLoopStagesAfterAcceptedPark(run.context, run.steps);

    // Reopened for this fix, so the earlier run's question is settled afresh.
    expect(handed[0]?.question).toBeUndefined();
    expect(handed).toMatchObject([
      {
        category: 'robustness',
        failureScenario: 'an empty list throws',
        id: 'review#2',
        notes: [
          'cannot_fix: needs a schema change',
          'carried from the parked run at this head',
        ],
      },
    ]);
  });

  test('parks on a carried Minor this run left standing with no fixer note of its own, never judging it on an earlier one', async () => {
    const run = harness({judgeMinors: {'review#2': 'defer-design'}});

    run.steps.runFix = async (_context, label, findings) => {
      run.log.push(
        `fix ${label} ${findings.map((entry) => entry.id).join(',')}`
      );

      for (const entry of findings) entry.outcome = 'recorded';

      return {after: 'c0', before: 'c0', heldOut: [], isCommitted: false};
    };
    run.context.preAuditHead = PARKED_HEAD;
    writeParkedRecord(run, [
      {
        file: 'src/a.ts',
        id: 'review#2',
        line: 3,
        notes: ['cannot_fix: needs a schema change'],
        outcome: 'recorded',
        severity: 'Minor',
        summary: 'left unfixed',
      },
    ]);

    const stopped = await runLoopStagesAfterAcceptedPark(
      run.context,
      run.steps
    ).then(
      () => undefined,
      (error: unknown) => error
    );

    expect(stopped).toBeInstanceOf(AuditStop);
    expect(run.log).not.toContain('judge minors review#2');
    expect(byId(run.context, 'review#2')?.outcome).toBe('recorded');
  });

  test("judges a carried Minor this run's fixer declined, never parking on an earlier run's brief ruling", async () => {
    const run = harness({
      fixLeaves: {'review#2': 'recorded'},
      judgeMinors: {'review#2': 'defer-design'},
    });

    run.context.preAuditHead = PARKED_HEAD;
    writeParkedRecord(run, [
      {
        file: 'src/a.ts',
        id: 'review#2',
        line: 3,
        notes: ['dispute: out of scope; brief: BRIEF-REQUIRES'],
        outcome: 'recorded',
        severity: 'Minor',
        summary: 'left unfixed',
      },
    ]);

    await runLoopStagesAfterAcceptedPark(run.context, run.steps);

    expect(run.log).toContain('judge minors review#2');
    expect(byId(run.context, 'review#2')?.outcome).toBe('deferred');
  });

  test.each([
    {
      fixed: 'review#2',
      isFolded: true,
      line: 3,
      name: 'folds a PR-review Minor with the same line and summary into the carried one',
    },
    {
      fixed: 'review#2',
      isDeferred: true,
      isFolded: true,
      line: 3,
      name: 'folds a PR-review Minor into a carried deferred one and fixes it',
    },
    {
      fixed: 'pr-review#1,review#2',
      isFolded: false,
      line: 9,
      name: 'keeps a PR-review Minor on another line as its own entry',
    },
    {
      fixed: 'pr-review#1,review#2',
      isFolded: false,
      line: 3,
      name: 'keeps another defect on the same line as its own entry',
      summary: 'an unescaped pattern',
    },
    {
      fixed: 'review#2',
      isFolded: false,
      isSecurity: true,
      line: 3,
      name: 'keeps a security raise on the same line as its own entry',
    },
  ])(
    '$name',
    async ({
      fixed,
      isDeferred = false,
      isFolded,
      isSecurity = false,
      line,
      summary = 'left unfixed',
    }) => {
      const run = harness({});
      const raisedAt = 'b'.repeat(40);

      run.steps.runPrReview = async (context) => {
        const raised = finding({
          ...MINOR,
          category: RAISED_CATEGORY,
          failureScenario: 'an empty list throws',
          id: 'pr-review#1',
          isSecurity,
          line,
          raisedAt,
          source: 'pr-review',
          summary,
        });

        context.state.findings.push(raised);

        return [raised];
      };
      run.context.preAuditHead = PARKED_HEAD;
      writeParkedRecord(run, [
        {
          file: 'src/a.ts',
          id: 'review#2',
          line: 3,
          ...(isDeferred ?
            {deferral: {by: 'judge', criterion: 2}, outcome: 'deferred'}
          : {outcome: 'recorded'}),
          raised_at: raisedAt,
          severity: 'Minor',
          summary: 'left unfixed',
        },
      ]);

      await runLoopStagesAfterAcceptedPark(run.context, run.steps);

      expect(byId(run.context, 'pr-review#1') === undefined).toBe(isFolded);
      expect(byId(run.context, 'review#2')?.category).toBe(
        isFolded ? RAISED_CATEGORY : 'defect'
      );
      expect(run.log).toContain(`fix pr-review ${fixed}`);
      expect(byId(run.context, 'review#2')).not.toHaveProperty('deferral');
    }
  );

  test("folds the PR review's raise into an unauthored carried deferred Minor, which stays deferred", async () => {
    const run = harness({});
    const raisedAt = 'b'.repeat(40);

    run.steps.authoredLines = () => isNoFindingAuthored;

    run.steps.runPrReview = async (context) => {
      const raised = finding({
        ...MINOR,
        id: 'pr-review#1',
        line: 3,
        raisedAt,
        source: 'pr-review',
        summary: 'needs a design call',
      });

      context.state.findings.push(raised);

      return [raised];
    };
    run.context.preAuditHead = PARKED_HEAD;
    writeParkedRecord(run, [
      {
        deferral: {by: 'judge', criterion: 2},
        file: 'src/a.ts',
        id: 'review#2',
        line: 3,
        outcome: 'deferred',
        raised_at: raisedAt,
        severity: 'Minor',
        summary: 'needs a design call',
      },
    ]);

    await runLoopStagesAfterAcceptedPark(run.context, run.steps);

    expect(byId(run.context, 'review#2')).toMatchObject({
      deferral: {by: 'judge', criterion: 2},
      outcome: 'deferred',
    });
    expect(byId(run.context, 'pr-review#1')).toBeUndefined();
  });

  test('fixes a PR-review raise of a carried deferred prose-check Minor in place of it', async () => {
    const run = harness({});
    const raisedAt = 'b'.repeat(40);

    run.steps.runPrReview = async (context) => {
      const raised = finding({
        ...MINOR,
        id: 'pr-review#1',
        line: 3,
        raisedAt,
        source: 'pr-review',
        summary: 'a stale sentence',
      });

      context.state.findings.push(raised);

      return [raised];
    };
    run.context.preAuditHead = PARKED_HEAD;
    writeParkedRecord(run, [
      {
        deferral: {by: 'driver', criterion: 4},
        file: 'src/a.ts',
        id: 'prose-check#1',
        line: 3,
        outcome: 'deferred',
        raised_at: raisedAt,
        severity: 'Minor',
        summary: 'a stale sentence',
      },
    ]);

    await runLoopStagesAfterAcceptedPark(run.context, run.steps);

    expect(run.log).toContain('fix pr-review pr-review#1');
    expect(byId(run.context, 'pr-review#1')?.outcome).toBe('fixed');
    expect(byId(run.context, 'prose-check#1')).toBeUndefined();
  });

  test('fixes a PR-review raise of a carried open prose-check Minor in place of it', async () => {
    const run = harness({});
    const raisedAt = 'b'.repeat(40);

    run.steps.runPrReview = async (context) => {
      const raised = finding({
        ...MINOR,
        id: 'pr-review#1',
        line: 3,
        raisedAt,
        source: 'pr-review',
        summary: 'a stale sentence',
      });

      context.state.findings.push(raised);

      return [raised];
    };
    run.context.preAuditHead = PARKED_HEAD;
    writeParkedRecord(run, [
      {
        file: 'src/a.ts',
        id: 'prose-check#1',
        line: 3,
        outcome: 'recorded',
        raised_at: raisedAt,
        severity: 'Minor',
        summary: 'a stale sentence',
      },
    ]);

    await runLoopStagesAfterAcceptedPark(run.context, run.steps);

    expect(run.log).toContain('fix pr-review pr-review#1');
    expect(byId(run.context, 'pr-review#1')?.outcome).toBe('fixed');
    expect(byId(run.context, 'prose-check#1')).toBeUndefined();
  });

  test('keeps a deferred Minor deferred under the criterion its record kept', async () => {
    const run = harness({});

    run.context.preAuditHead = PARKED_HEAD;
    writeParkedRecord(run, [
      {
        deferral: {by: 'judge', criterion: 2},
        file: 'src/a.ts',
        id: 'review#2',
        line: 3,
        outcome: 'deferred',
        severity: 'Minor',
        summary: 'needs a design call',
      },
    ]);

    await runLoopStagesAfterAcceptedPark(run.context, run.steps);

    expect(byId(run.context, 'review#2')).toMatchObject({
      deferral: {by: 'judge', criterion: 2},
      outcome: 'deferred',
    });
  });

  test('keeps a deferred Minor whose line no longer reads as authored', async () => {
    const run = harness({});

    run.steps.authoredLines = () => isNoFindingAuthored;
    run.context.preAuditHead = PARKED_HEAD;
    writeParkedRecord(run, [
      {
        deferral: {by: 'driver', criterion: 4},
        file: 'src/a.ts',
        id: 'review#2',
        line: 3,
        outcome: 'deferred',
        severity: 'Minor',
        summary: 'raised too late',
      },
    ]);

    await runLoopStagesAfterAcceptedPark(run.context, run.steps);

    expect(byId(run.context, 'review#2')).toMatchObject({
      deferral: {by: 'driver', criterion: 4},
      outcome: 'deferred',
    });
  });

  test('a rerun without --loop still tracks the Minors a loop park left', async () => {
    const run = harness({});

    run.context.preAuditHead = PARKED_HEAD;
    writeParkedRecord(run, [
      {
        deferral: {by: 'judge', criterion: 1},
        file: 'src/a.ts',
        id: 'review#2',
        line: 3,
        outcome: 'deferred',
        severity: 'Minor',
        summary: 'a rare edge',
      },
      {
        file: 'src/a.ts',
        id: 'review#3',
        line: 3,
        outcome: 'recorded',
        severity: 'Minor',
        summary: 'recorded for follow-up',
      },
    ]);

    await runStagesAfterAcceptedPark(run.context, run.steps);

    expect(byId(run.context, 'review#2')).toMatchObject({
      deferral: {by: 'judge', criterion: 1},
      outcome: 'deferred',
    });
    expect(byId(run.context, 'review#3')).toMatchObject({
      outcome: 'recorded',
    });
  });

  test('defers a carried prose-check Minor as raised after the last round, never parking on it', async () => {
    const run = harness({});

    run.context.preAuditHead = PARKED_HEAD;
    writeParkedRecord(run, [
      {
        file: 'src/a.ts',
        id: 'prose-check#1',
        line: 3,
        outcome: 'recorded',
        severity: 'Minor',
        summary: 'a stale sentence',
      },
    ]);

    await runLoopStagesAfterAcceptedPark(run.context, run.steps);

    expect(byId(run.context, 'prose-check#1')).toMatchObject({
      deferral: {by: 'driver', criterion: 4},
      outcome: 'deferred',
    });
  });
});
