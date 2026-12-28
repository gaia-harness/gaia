/** The test judge beside the first review: a weak test the pull request wrote is tightened in the one fix round, and any other verdict is only recorded. */
import {describe, expect, test} from 'vitest';
import {recheckFindings} from '../review-scope.js';
import {
  ARTIFACT,
  audit,
  outcomes,
  routed,
  rows,
  WEAK,
} from './test-judge-world.js';

const TIGHTENED = {signal: 's2'};

const SIBLING = {fullName: 'refuses a bad row', signal: 's9'};

describe.each(['default', 'specialist'] as const)('in the %s audit', (flow) => {
  test("a weak test is tightened in the review's own fix round, and judged again", async () => {
    const {asked, commitCount, context, stop} = await audit({
      flow,
      routes: [
        [routed('evaluate')],
        [WEAK],
        [routed('evaluate', TIGHTENED)],
        [routed('keep', TIGHTENED)],
      ],
    });

    expect(stop).toBeUndefined();
    expect(outcomes(context)).toEqual(['src/d.ts fixed', 'src/c.ts fixed']);
    expect(commitCount).toBe(1);
    expect(asked.filter((step) => !step.startsWith('fix'))).toEqual([
      'test-judge',
      'worthiness',
    ]);
    expect(rows(context)).toEqual([]);
  });

  test('a delete verdict changes no file and is recorded for a person', async () => {
    const DELETE = routed('delete', {artifact: 'a copy'});
    const {asked, context, stop} = await audit({
      flow,
      routes: [[routed('evaluate')], [DELETE], [DELETE]],
    });

    expect(stop).toBeUndefined();
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
    expect(asked).not.toContain('worthiness');
    expect(rows(context)).toEqual(['worthiness/delete saves a row: a copy']);
  });

  test.each(['cannot_fix', 'disputed'])(
    'a weak test the fixer answers %s is one recorded row, and never parks',
    async (disposition) => {
      const {asked, context, stop} = await audit({
        disposition,
        flow,
        routes: [[WEAK], [WEAK]],
      });

      expect(stop).toBeUndefined();
      expect(outcomes(context)).toEqual([
        'src/d.ts fixed',
        'src/c.ts recorded',
      ]);
      expect(asked.every((step) => step.startsWith('fix'))).toBe(true);
      expect(rows(context)).toEqual([
        `worthiness/fix saves a row: ${ARTIFACT}`,
      ]);
    }
  );

  test('a tightened test that is still weak is not reported as fixed', async () => {
    const STILL = routed('fix', {artifact: 'still hollow', ...TIGHTENED});
    const {context} = await audit({
      flow,
      routes: [[WEAK], [routed('evaluate', TIGHTENED)], [STILL]],
    });

    expect(outcomes(context)).toEqual(['src/d.ts fixed', 'src/c.ts recorded']);
    expect(rows(context)).toEqual(['worthiness/fix saves a row: still hollow']);
  });

  describe('a fix that adds a second test and leaves the judged one unchanged', () => {
    test('keeps the finding fixed when the judge says the complaint is met', async () => {
      const {asked, context, stop} = await audit({
        answers: {'saves a row': routed('keep')},
        flow,
        routes: [
          [WEAK],
          [WEAK, routed('evaluate', SIBLING)],
          [WEAK, routed('keep', SIBLING)],
        ],
      });

      expect(stop).toBeUndefined();
      expect(asked.filter((step) => step === 'worthiness')).toHaveLength(1);
      expect(outcomes(context)).toEqual(['src/d.ts fixed', 'src/c.ts fixed']);
      expect(rows(context)).toEqual([]);
    });

    test('records the finding with the new reason when it is not met', async () => {
      const {context, stop} = await audit({
        answers: {'saves a row': routed('fix', {artifact: 'still hollow'})},
        flow,
        routes: [
          [WEAK],
          [WEAK, routed('evaluate', SIBLING)],
          [WEAK, routed('keep', SIBLING)],
        ],
      });

      expect(stop).toBeUndefined();
      expect(outcomes(context)).toEqual([
        'src/d.ts fixed',
        'src/c.ts recorded',
      ]);
      expect(rows(context)).toEqual([
        'worthiness/fix saves a row: still hollow',
      ]);
    });
  });

  test('a tightened test that fails a check costs the other fix nothing', async () => {
    const {asked, commitCount, context, stop} = await audit({
      flow,
      gate: {typecheck: [1]},
      routes: [[WEAK], [WEAK]],
    });

    expect(stop).toBeUndefined();
    expect(asked).toContain('continued');
    expect(outcomes(context)).toEqual(['src/d.ts fixed', 'src/c.ts recorded']);
    expect(commitCount).toBe(1);
  });

  test('a judge that fails leaves its tests unjudged and the run goes on', async () => {
    const UNJUDGED = [routed('evaluate')];
    const {context, stop} = await audit({
      flow,
      judgment: {isOk: false},
      routes: [UNJUDGED, UNJUDGED, UNJUDGED, UNJUDGED],
    });

    expect(stop).toBeUndefined();
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
    expect(context.state.testValue).toEqual({
      checked: 0,
      recorded: 0,
      unjudged: 1,
    });
  });

  test('a merge base with no weak-test check hands no weak test to the fixer, and records it', async () => {
    const {context, stop} = await audit({
      flow,
      isBaseUnguarded: true,
      routes: [[WEAK], [WEAK]],
    });

    expect(stop).toBeUndefined();
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
    expect(rows(context)).toEqual([`worthiness/fix saves a row: ${ARTIFACT}`]);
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

test('no later run is handed a weak test: its verdict waits in the ledger', async () => {
  const {context} = await audit({
    disposition: 'cannot_fix',
    flow: 'default',
    routes: [[WEAK], [WEAK]],
  });

  expect(recheckFindings(context.state.findings).map(({file}) => file)).toEqual(
    ['src/d.ts']
  );
});
