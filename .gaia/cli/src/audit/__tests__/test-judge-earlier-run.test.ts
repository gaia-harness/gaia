/** A weak verdict stored by a run that parked after its fixes: the next run raises it only when no commit has changed the test's file since. */
import {describe, expect, test} from 'vitest';
import {ARTIFACT, audit, outcomes, routed, rows} from './test-judge-world.js';

const JUDGED_EARLIER = routed('fix', {
  artifact: ARTIFACT,
  judgedAt: '2026-01-02T00:00:00.500Z',
});

const AFTER = '2026-01-02T00:05:00Z';

describe.each(['default', 'specialist'] as const)('in the %s audit', (flow) => {
  test('is asked about again when a commit has changed its file since, and not raised once met', async () => {
    const {asked, context, stop} = await audit({
      answers: {'saves a row': routed('keep')},
      flow,
      lastCommitAt: AFTER,
      routes: [[JUDGED_EARLIER], [JUDGED_EARLIER], [routed('keep')]],
    });

    expect(stop).toBeUndefined();
    expect(asked.filter((step) => !step.startsWith('fix'))).toEqual([
      'test-judge',
    ]);
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
    expect(rows(context)).toEqual([]);
  });

  test('is asked about again when that run recorded it as a residual and a commit has changed its file since', async () => {
    const settled = routed('settled', {
      artifact: ARTIFACT,
      judgedAt: '2026-01-02T00:00:00.500Z',
    });
    const {asked, stop} = await audit({
      answers: {'saves a row': routed('keep')},
      flow,
      lastCommitAt: AFTER,
      routes: [[settled], [settled], [routed('keep')]],
    });

    expect(stop).toBeUndefined();
    expect(asked.filter((step) => !step.startsWith('fix'))).toEqual([
      'test-judge',
    ]);
  });

  test('is raised with the new reason when it is not met', async () => {
    const {context} = await audit({
      answers: {'saves a row': routed('fix', {artifact: 'still hollow'})},
      disposition: 'cannot_fix',
      flow,
      lastCommitAt: AFTER,
      routes: [
        [JUDGED_EARLIER],
        [JUDGED_EARLIER],
        [routed('fix', {artifact: 'still hollow'})],
      ],
    });

    expect(outcomes(context)).toEqual(['src/d.ts fixed', 'src/c.ts recorded']);
    expect(rows(context)).toEqual(['worthiness/fix saves a row: still hollow']);
  });

  test('is neither raised nor published when the judge gives no new one', async () => {
    const {asked, context, stop} = await audit({
      flow,
      isRecordFailing: true,
      lastCommitAt: AFTER,
      routes: Array.from({length: 4}, () => [JUDGED_EARLIER]),
    });

    expect(stop).toBeUndefined();
    expect(asked).toContain('worthiness');
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
    expect(rows(context)).toEqual([]);
    expect(context.state.testValue).toEqual({
      checked: 0,
      notJudgedAgain: 1,
      recorded: 0,
    });
  });

  test('is raised with no call when no commit has changed its file since', async () => {
    const {asked, context} = await audit({
      disposition: 'cannot_fix',
      flow,
      lastCommitAt: '2026-01-01T23:55:00Z',
      routes: [[JUDGED_EARLIER], [JUDGED_EARLIER]],
    });

    expect(asked).not.toContain('test-judge');
    expect(rows(context)).toEqual([`worthiness/fix saves a row: ${ARTIFACT}`]);
  });
});
