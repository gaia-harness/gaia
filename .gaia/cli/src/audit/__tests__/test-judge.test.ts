/** The test judge beside the first review: the audit records what it says of a test and never fixes one. */
import {describe, expect, test} from 'vitest';
import {ARTIFACT, audit, outcomes, routed, rows} from './test-judge-world.js';

describe.each(['default', 'specialist'] as const)('in the %s audit', (flow) => {
  test.each(['fix', 'delete'])(
    'a %s verdict on a test is recorded for a person, and no fix takes it',
    async (route) => {
      const verdict = routed(route, {artifact: ARTIFACT});
      const {asked, commitCount, context, stop} = await audit({
        flow,
        routes: [[routed('evaluate')], [verdict], [verdict]],
      });

      expect(stop).toBeUndefined();
      expect(outcomes(context)).toEqual(['src/d.ts fixed']);
      expect(commitCount).toBe(1);
      expect(asked.filter((step) => !step.startsWith('fix'))).toEqual([
        'test-judge',
      ]);
      expect(rows(context)).toEqual([
        `worthiness/${route} saves a row: ${ARTIFACT}`,
      ]);
    }
  );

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
