/** When each audit flow brings the threads up to date: once a step's findings stand and before their fix, and again when one is declined. */
import {expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {runDefaultFlow} from '../default-flow.js';
import {runLoopFlow} from '../loop-flow.js';
import {runFlow} from '../run.js';
import {
  harness as defaultHarness,
  protectedMajor,
} from './default-flow-harness.js';
import {harness as loopHarness} from './loop-harness.js';
import {harness, MAJOR} from './run-harness.js';

// Logs each sync with the outcome every finding has by then.
const watched = <
  Run extends Pick<ReturnType<typeof harness>, 'context' | 'log'>,
>(
  run: Run
): Run => {
  run.context.syncThreads = async () => {
    run.log.push(
      `threads ${run.context.state.findings.map(({outcome}) => outcome).join(',')}`
    );
  };

  return run;
};

test('a specialist audit shows both reviews’ findings after the challengers, before the first fix', async () => {
  const {context, log, steps} = watched(
    harness({prReview: [MAJOR], reviews: {review: [MAJOR]}})
  );

  await runFlow(context, steps);

  const challenged = log.findIndex((line) => line.startsWith('challenge'));

  expect(log.slice(challenged, challenged + 3)).toEqual([
    'challenge review#1,pr-review#1',
    'threads open,open',
    expect.stringMatching(/^fix review/),
  ]);
});

test('what was found is shown when a challenger stops the run', async () => {
  const {context, log, steps} = watched(harness({reviews: {review: [MAJOR]}}));

  steps.challengeFindings = async () => {
    throw new AuditStop('interrupted', 'rate limited');
  };

  await expect(runFlow(context, steps)).rejects.toThrow('rate limited');

  expect(log.at(-1)).toBe('threads open');
});

test('a finding the judge refutes is answered before the run goes on', async () => {
  const run = watched(harness({reviews: {review: [MAJOR]}}));

  run.steps.runFix = async () => ({
    after: 'c0',
    before: 'c0',
    heldOut: [],
    isCommitted: false,
  });

  await runFlow(run.context, run.steps);

  const judged = run.log.indexOf('judge review#1');

  expect(run.log[judged + 1]).toBe('threads refuted');
});

test('the full loop answers a Minor the judge declines after the last fix', async () => {
  const run = watched(
    loopHarness({
      fixLeaves: {'review#1': 'recorded'},
      judgeMinors: {'review#1': 'out-of-model'},
      reviews: {review: [{severity: 'Minor'}]},
    })
  );

  await runLoopFlow(run.context, run.steps);

  const judged = run.log.indexOf('judge minors review#1');

  expect(run.log[judged + 1]).toBe('threads refuted');
});

test('a default audit shows findings no fix takes, and a refuted one, before its final gate', async () => {
  const recorded = watched(
    defaultHarness({review: [{outcome: 'recorded', severity: 'Minor'}]})
  );

  await runDefaultFlow(recorded.context, recorded.steps);

  expect(recorded.log.slice(0, 2)).toEqual([
    'review first-review',
    'threads recorded',
  ]);

  const refuted = watched(
    protectedMajor({challenge: 'REFUTED: src/b.ts:3 guards it'})
  );

  await runDefaultFlow(refuted.context, refuted.steps);

  expect(refuted.log).toContain('threads refuted');
});
