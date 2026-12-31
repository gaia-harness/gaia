/** The test judge beside the first review: a weak test is tightened in a fix round the run does anyway, and any other verdict is only recorded. */
import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {recheckFindings} from '../review-scope.js';
import {addFindings} from '../review.js';
import {weakTestTargets} from '../weak-tests.js';
import {refreshTestRows} from '../worthiness-recorded.js';
import type {RouteElement} from '../worthiness-route.js';
import {NO_FIX, raisedAgain, rerun, STANDING} from './accepted-park-world.js';
import {
  ARTIFACT,
  audit,
  outcomes,
  routed,
  rows,
  WEAK,
} from './test-judge-world.js';

const TIGHTENED = {signal: 's2'};

const LISTED = `worthiness/fix saves a row: ${ARTIFACT}`;

const isFix = (step: string): boolean => step.startsWith('fix');

describe.each(['default', 'specialist'] as const)('in the %s audit', (flow) => {
  test("a weak test is tightened in the review's own fix round, and recorded as not judged since", async () => {
    const {asked, commitCount, context, stop} = await audit({
      flow,
      routes: [[routed('evaluate')], [WEAK], [routed('evaluate', TIGHTENED)]],
    });

    expect(stop).toBeUndefined();
    expect(outcomes(context)).toEqual(['src/d.ts fixed', 'src/c.ts fixed']);
    expect(commitCount).toBe(1);
    expect(asked.filter((step) => !isFix(step))).toEqual(['test-judge']);
    expect(context.state.testValue).toMatchObject({unjudged: 1});
    expect(rows(context)).toEqual([]);
  });

  test('a weak test alone starts no fix round, and is listed', async () => {
    const {asked, commitCount, context, stop} = await audit({
      flow,
      isClean: true,
      routes: [[routed('evaluate')], [WEAK], [WEAK]],
    });

    expect(stop).toBeUndefined();
    expect(asked.filter(isFix)).toEqual([]);
    expect(commitCount).toBe(0);
    expect(outcomes(context)).toEqual([]);
    expect(rows(context)).toEqual([LISTED]);
  });

  test('a weak test an earlier run listed is offered to a round again', async () => {
    const listed = routed('settled', {artifact: ARTIFACT, verdict: 'fix'});
    const {context, stop} = await audit({
      flow,
      routes: [[listed], [routed('evaluate', TIGHTENED)]],
    });

    expect(stop).toBeUndefined();
    expect(outcomes(context)).toEqual(['src/d.ts fixed', 'src/c.ts fixed']);
  });

  test.each([
    ['a delete verdict', routed('delete', {artifact: ARTIFACT}), 'delete'],
    [
      'a weak test the pull request did not write',
      routed('file', {artifact: ARTIFACT, isAuthored: false, verdict: 'fix'}),
      'file',
    ],
  ])('%s is recorded, and no fix takes it', async (_name, verdict, route) => {
    const {commitCount, context, stop} = await audit({
      flow,
      routes: [[routed('evaluate')], [verdict], [verdict]],
    });

    expect(stop).toBeUndefined();
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
    expect(commitCount).toBe(1);
    expect(rows(context)).toEqual([
      `worthiness/${route} saves a row: ${ARTIFACT}`,
    ]);
  });

  test.each(['cannot_fix', 'disputed'])(
    'a weak test the fixer answers %s is one listed row, and never parks',
    async (disposition) => {
      const {asked, context, stop} = await audit({
        disposition,
        flow,
        routes: [[WEAK], [WEAK]],
      });

      expect(stop).toBeUndefined();
      // No refuter is asked about a weak test: every answer lists it.
      expect(asked.filter((step) => step.startsWith('dispute'))).toEqual([]);
      expect(outcomes(context)).toEqual(['src/d.ts fixed']);
      expect(rows(context)).toEqual([LISTED]);
    }
  );

  test('a weak test whose fix left it as it was is listed as weak, and not also as fixed', async () => {
    const {asked, context, stop} = await audit({
      flow,
      routes: [[WEAK], [WEAK]],
    });

    expect(stop).toBeUndefined();
    expect(asked.filter((step) => !isFix(step))).toEqual([]);
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
    expect(rows(context)).toEqual([LISTED]);
    expect(context.state.testValue).not.toHaveProperty('notJudgedAgain');
  });

  test('a run that ends before its last pass does not show an earlier row beside a fixed finding of that test', async () => {
    const {context} = await audit({
      flow,
      routes: [[WEAK], [routed('evaluate', TIGHTENED)]],
    });
    const file = '/run/recorded-residuals.jsonl';
    const row = JSON.stringify({
      fullName: 'saves a row',
      line: 1,
      path: 'src/c.ts',
      reason: ARTIFACT,
      signal: 's1',
      source: 'worthiness',
    });
    const written = new Map([[file, `${row}\n`]]);

    // As the first route left it.
    context.state.judgedTests = [WEAK as RouteElement];

    refreshTestRows({
      ...context,
      effects: {
        ...context.effects,
        readFile: (name) => written.get(name),
        writeFile: (name, text) => {
          written.set(name, text);
        },
      },
      runFolder: '/run',
    });

    expect(rows(context)).toEqual([
      `worthiness/residual saves a row: ${ARTIFACT}`,
    ]);
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
  });

  test('a tightened test that fails a check costs the other fix nothing', async () => {
    const {asked, commitCount, context, stop} = await audit({
      flow,
      gate: {typecheck: [1]},
      routes: [[WEAK], [WEAK]],
    });

    expect(stop).toBeUndefined();
    expect(asked).toContain('continued');
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
    expect(commitCount).toBe(1);
    expect(rows(context)).toEqual([LISTED]);
  });

  test('a tightened test that fails the unit suite is undone in the fix gate', async () => {
    const {asked, commitCount, context, stop} = await audit({
      flow,
      gate: {unit: [1]},
      routes: [[WEAK], [WEAK]],
    });

    expect(stop).toBeUndefined();
    expect(asked).toContain('continued');
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
    expect(commitCount).toBe(1);
    expect(rows(context)).toEqual([LISTED]);
  });

  test('a merge base with no weak-test check hands no weak test to the fixer', async () => {
    const {context, stop} = await audit({
      flow,
      isBaseUnguarded: true,
      routes: [[WEAK], [WEAK]],
    });

    expect(stop).toBeUndefined();
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
    expect(rows(context)).toEqual([LISTED]);
  });

  test('a judge that fails leaves its tests unjudged and the run goes on', async () => {
    const UNJUDGED = [routed('evaluate')];
    const {context, stop} = await audit({
      flow,
      judgment: {isOk: false},
      routes: [UNJUDGED, UNJUDGED, UNJUDGED],
    });

    expect(stop).toBeUndefined();
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
    expect(context.state.testValue).toEqual({
      checked: 0,
      recorded: 0,
      unjudged: 1,
    });
  });

  test('a test an earlier run left not judged is put to the test judge', async () => {
    const {asked, context, stop} = await audit({
      flow,
      isClean: true,
      routes: [
        [
          routed('evaluate', {
            artifact: 'the test judge gave no verdict',
            verdict: 'unjudged',
          }),
        ],
        [routed('keep')],
        [routed('keep')],
      ],
    });

    expect(stop).toBeUndefined();
    expect(asked).toEqual(['test-judge']);
    expect(context.state.testValue).toEqual({checked: 1, recorded: 0});
  });

  test('a judge that changes the tree parks the run, and its head is not reviewed', async () => {
    const {context, stop} = await audit({
      flow,
      isCommitting: true,
      routes: [[routed('evaluate')]],
    });

    expect(stop).toMatchObject({
      message: 'the worthiness evaluator changed the tree',
      verdict: 'parked',
    });
    expect(context.state.reviewedHead).toBeUndefined();
  });
});

test('a specialist rerun that left the weak test out runs no unit suite in its fix gate', async () => {
  const {asked, commitCount, context, stop} = await audit({
    flow: 'specialist',
    // Another finding's fix breaks the suite for as long as the gate runs it.
    gate: {unit: [1, 1, 1, 1, 1, 1]},
    routes: [[WEAK], [WEAK]],
    // The undo touches the kept fix's file, so the round has to run again.
    undoneFiles: ['src/d.ts'],
  });

  expect(stop).toBeUndefined();
  expect(asked.filter(isFix)).toHaveLength(2);
  expect(outcomes(context)).toEqual(['src/d.ts fixed']);
  expect(commitCount).toBe(1);
  expect(rows(context)).toEqual([LISTED]);
});

test('a specialist round runs the unit suite on a weak test the fixer edited but called polish', async () => {
  const {asked, commitCount, context, stop} = await audit({
    disposition: 'disputed',
    flow: 'specialist',
    gate: {unit: [1]},
    isEditedAsPolish: true,
    routes: [[WEAK], [WEAK]],
  });

  expect(stop).toBeUndefined();
  expect(asked).toContain('continued');
  expect(outcomes(context)).toEqual(['src/d.ts fixed']);
  expect(commitCount).toBe(1);
  expect(rows(context)).toEqual([LISTED]);
});

test('a specialist round whose fixer declined the weak test asks for no gate repair', async () => {
  const {asked, commitCount, context, stop} = await audit({
    disposition: 'cannot_fix',
    flow: 'specialist',
    // The other finding's fix would break the unit suite if the gate ran it.
    gate: {unit: [1, 1, 1, 1, 1, 1]},
    routes: [[WEAK], [WEAK]],
  });

  expect(stop).toBeUndefined();
  expect(asked).not.toContain('continued');
  expect(outcomes(context)).toEqual(['src/d.ts fixed']);
  expect(commitCount).toBe(1);
  expect(rows(context)).toEqual([LISTED]);
});

test('only the first round of a run takes a weak test: a later one may have no repair left', async () => {
  const UNJUDGED = [routed('evaluate')];
  const {context} = await audit({
    flow: 'default',
    judgment: {isOk: false},
    routes: [UNJUDGED, UNJUDGED, [WEAK], [WEAK]],
  });

  expect(context.state.judgedTests).toMatchObject([{verdict: 'fix'}]);

  await runFix(
    context,
    'ci',
    addFindings(context, 'ci', [
      {file: 'src/d.ts', line: 1, severity: 'Major', summary: 'check x fails'},
    ])
  );

  expect(outcomes(context)).toEqual(['src/d.ts fixed', 'src/d.ts fixed']);
});

test('a later fix round keeps a weak test whose fix a review said did not hold', async () => {
  const {context} = await audit({
    flow: 'default',
    routes: [[WEAK], [routed('evaluate', TIGHTENED)]],
  });

  addFindings(context, 'fix-review', [
    {
      failure_scenario: 'it still passes when the save throws',
      file: 'src/c.ts',
      id: 'test-value#1',
      severity: 'Minor',
      worked_before: false,
    },
  ]);
  await runFix(
    context,
    'ci',
    addFindings(context, 'ci', [
      {file: 'src/d.ts', line: 1, severity: 'Major', summary: 'check x fails'},
    ])
  );

  expect(outcomes(context)).toContain('src/c.ts recorded');
});

test("no later run's review re-checks a weak test: its verdict waits in the ledger", async () => {
  const {context} = await audit({
    flow: 'default',
    routes: [[WEAK], [routed('evaluate', TIGHTENED)]],
  });

  expect(recheckFindings(context.state.findings).map(({file}) => file)).toEqual(
    ['src/d.ts']
  );
});

test('a rerun after an accepted park offers a stored weak test to its first fix round', async () => {
  const offered: string[] = [];

  await rerun([STANDING], {
    runFix: async (context) => {
      context.effects.writeFile(
        '/machinery/.gaia/scripts/audit-fix-verify-tests-lib.sh',
        'add_error weak-test-lost'
      );
      offered.push(...weakTestTargets(context).map(({file}) => file));

      return NO_FIX;
    },
    runPrReview: async ({state}) => {
      const major = {
        ...raisedAgain(),
        severity: 'Major' as const,
        summary: 'a new defect',
      };

      state.firstRoute = [{...(WEAK as RouteElement), file: 'src/own.ts'}];
      state.findings.push(major);

      return [major];
    },
  });

  expect(offered[0]).toBe('src/own.ts');
});
