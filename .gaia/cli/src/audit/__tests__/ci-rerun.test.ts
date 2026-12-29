/** Reruns of CI checks: one still unfinished when the wait gives up, and one that failed. */
import {describe, expect, test, vi} from 'vitest';
import {waitForCi} from '../ci.js';
import {NEW_HEAD, OLD_HEAD} from './ci-fixture.js';
import {running, stuckOn} from './ci-rerun-fixture.js';
import {fail, ok} from './fake-effects.js';

vi.mock('../review.js', () => ({
  addFindings: (_context: unknown, source: string, raw: object[]) =>
    raw.map((entry, index) => ({...entry, id: `${source}#${index + 1}`})),
}));

describe('waitForCi on a check that never finishes', () => {
  test('cancels and reruns the run behind it once, then goes green', async () => {
    const {context, ghRuns} = stuckOn(
      [running('test', '99'), running('docs', '55')],
      [5, 0]
    );

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect(ghRuns()).toEqual(['cancel 99', 'rerun 99']);
    // One event over both waits and the rerun between them.
    expect(
      context.effects
        .readFile(`${context.auditFolder}/events.jsonl`)
        ?.match(/"stage-time"/g)
    ).toHaveLength(1);
  });

  test('reruns a check with a pending run although another run of that name passed', async () => {
    const {context, ghRuns} = stuckOn(
      [{name: 'test', state: 'success', url: ''}, running('test', '99')],
      [5, 0]
    );

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect(ghRuns()).toEqual(['cancel 99', 'rerun 99']);
  });

  test('ends the wait on the new attempt’s own checks while its run stays open', async () => {
    const {context, effects} = stuckOn([running('test', '99')], [5, 0], {
      isRerunHung: true,
    });
    const {run} = effects;
    let isRerun = false;

    effects.run = (command, args, options) => {
      if (args[1] === 'rerun') isRerun = true;

      return isRerun && args[2]?.endsWith(`${NEW_HEAD}/check-runs`) ?
          ok(
            JSON.stringify({
              app: 'github-actions',
              id: 2,
              name: 'test',
              state: 'success',
              status: 'completed',
              url: 'https://github.com/o/r/actions/runs/99/job/2',
            })
          )
        : run(command, args, options);
    };

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
  });

  test('takes no row the cancel itself created for the new attempt’s result', async () => {
    const {context, effects} = stuckOn([running('shard 1', '99')], [5, 0], {
      isRerunHung: true,
    });
    const {run} = effects;
    let isCancelled = false;

    effects.run = (command, args, options) => {
      if (args[1] === 'cancel') isCancelled = true;

      return isCancelled && args[2]?.endsWith(`${NEW_HEAD}/check-runs`) ?
          ok(
            JSON.stringify({
              app: 'github-actions',
              id: 5,
              name: 'test',
              state: 'failure',
              status: 'completed',
              url: 'https://github.com/o/r/actions/runs/99/job/5',
            })
          )
        : run(command, args, options);
    };

    await expect(waitForCi(context)).rejects.toThrow('CI did not finish');
  });

  test('parks when the rerun does not finish either, with no second rerun', async () => {
    const {context, ghRuns} = stuckOn([running('test', '99')], [5, 5, 0]);

    await expect(waitForCi(context)).rejects.toMatchObject({
      isUnfinishedOnly: true,
      message: 'CI did not finish',
      verdict: 'parked',
    });
    expect(ghRuns()).toEqual(['cancel 99', 'rerun 99']);
  });

  test('reruns the runs still going when the check waits on them and has no run of its own', async () => {
    const {context, ghRuns} = stuckOn([running('shard 1', '77')], [5, 0]);

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect(ghRuns()).toEqual(['cancel 77', 'rerun 77']);
  });

  test('a cancelled run slow to end is still started again', async () => {
    const {context, ghRuns} = stuckOn([running('test', '99')], [5, 0], {
      isCancelSlow: true,
    });

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect(ghRuns()).toEqual(['cancel 99', 'rerun 99']);
  });

  test('a run that finished as the cancel was refused is not started again', async () => {
    const {context, effects, ghRuns} = stuckOn([running('test', '99')], [5, 0]);
    const {run} = effects;
    let isEnded = false;

    effects.run = (command, args, options) => {
      const answer = run(command, args, options);

      if (command !== 'gh' || args[0] !== 'run') return answer;

      if (args[1] === 'cancel') {
        isEnded = true;

        return fail('cannot cancel a completed run');
      }

      return args[1] === 'view' && isEnded ? ok('1 completed\n') : answer;
    };

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect(ghRuns()).toEqual(['cancel 99']);
  });

  test('names a run it cancelled and could not start again', async () => {
    const {context} = stuckOn([running('test', '99')], [5, 0], {
      isRerunRefused: true,
    });

    await expect(waitForCi(context)).rejects.toMatchObject({
      isUnfinishedOnly: true,
      message:
        'CI did not finish: rerun GitHub Actions run(s) 99, which the audit cancelled but could not start again',
    });
  });

  test('parks without reading the checks again while the new attempt has not finished', async () => {
    const {context, ghRuns} = stuckOn([running('test', '99')], [5, 0], {
      isRerunHung: true,
    });

    await expect(waitForCi(context)).rejects.toThrow('CI did not finish');
    expect(ghRuns()).toEqual(['cancel 99', 'rerun 99']);
  });

  test('starts no rerun and reads no further once the audit stops', async () => {
    const {context, effects, ghRuns} = stuckOn(
      [running('test', '99')],
      [5, 0],
      {
        isCancelSlow: true,
      }
    );
    const {run} = effects;
    let isStopped = false;
    let reads = 0;

    effects.isStopped = () => isStopped;

    effects.run = (command, args, options) => {
      if (command === 'gh' && args[0] === 'run' && args[1] === 'view') {
        reads += 1;
      }

      if (command === 'gh' && args[1] === 'cancel') isStopped = true;

      return run(command, args, options);
    };

    await expect(waitForCi(context)).rejects.toThrow('CI did not finish');
    expect(ghRuns()).toEqual(['cancel 99']);
    expect(reads).toBe(1);
    // What the interrupted audit's published reason names.
    expect(context.state.ciLeftCancelled).toEqual(['99']);
  });

  test('parks at once, with nothing rerun, when no check is required', async () => {
    const {context, ghRuns} = stuckOn([running('test', '99')], [5, 0], {
      required: [],
    });

    await expect(waitForCi(context)).rejects.toThrow('CI did not finish');
    expect(ghRuns()).toEqual([]);
  });

  test.each<[string, object[], boolean, string[]]>([
    [
      'another service posts',
      [{name: 'test', state: null, status: 'queued', url: 'https://ci.test/1'}],
      false,
      [],
    ],
    [
      'GitHub refuses to rerun',
      [running('test', '99')],
      true,
      ['cancel 99', 'rerun 99'],
    ],
  ])(
    'parks at once on a check %s',
    async (_title, runs, isRerunRefused, ghCalls) => {
      const {context, ghRuns} = stuckOn(runs, [5, 0], {isRerunRefused});

      await expect(waitForCi(context)).rejects.toThrow('CI did not finish');
      expect(ghRuns()).toEqual(ghCalls);
    }
  );
});

describe('waitForCi on a check that failed', () => {
  const failed = {
    ...running('test', '99'),
    state: 'failure',
    status: 'completed',
  };

  test('reruns its failed jobs once, and one that passes then gives no finding', async () => {
    const {context, ghRuns} = stuckOn([failed], [4, 0], {
      isEnded: true,
    });

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect(ghRuns()).toEqual(['rerun 99 --failed']);
    expect(context.state.findings).toEqual([]);
  });

  test('keeps its rerun while another check is still unfinished', async () => {
    const flaky = {...failed, id: 10};
    const build = {...running('build', '55'), id: 20};
    const {context, effects, ghRuns} = stuckOn([flaky, build], [4, 4, 0], {
      required: ['test', 'build'],
    });
    const {run} = effects;
    let isBuildRerun = false;
    let isTestRerun = false;

    effects.run = (command, args, options) => {
      const answer = run(command, args, options);

      if (args[1] === 'rerun' && args[2] === '55') isBuildRerun = true;

      if (args[1] === 'rerun' && args[2] === '99') isTestRerun = true;

      if (args[1] === 'view' && args[2] === '99' && !isTestRerun) {
        return ok('1 completed\n');
      }

      return isBuildRerun && args[2]?.endsWith(`${NEW_HEAD}/check-runs`) ?
          ok(
            [flaky, {...build, id: 21, state: 'success', status: 'completed'}]
              .map((row) => JSON.stringify(row))
              .join('\n')
          )
        : answer;
    };

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect(ghRuns()).toEqual(['cancel 55', 'rerun 55', 'rerun 99 --failed']);
    expect(context.state.findings).toEqual([]);
  });

  // `failsAfter` is the check that fails once the run has been restarted.
  const restartedThenFailing = (
    failsAfter: 'build' | 'test'
  ): ReturnType<typeof stuckOn> => {
    const passed = {state: 'success', status: 'completed'};
    const failedNow = {state: 'failure', status: 'completed'};
    const build = {...running('build', '99'), ...passed, id: 20};
    const world = stuckOn([failed, build], [4, 4, 0], {
      required: ['test', 'build'],
    });
    const {effects} = world;
    const {run, runs} = effects;
    let isRestarted = false;

    effects.run = (command, args, options) => {
      const answer = run(command, args, options);
      const asked = runs.filter((entry) => entry.args[1] === 'rerun').length;

      if (args[1] === 'cancel') isRestarted = true;

      // The first rerun of the failed jobs hangs on `test`.
      const isHung = asked === 1 && !isRestarted;

      if (args[1] === 'view') {
        return ok(`${asked + 1} ${isHung ? 'in_progress' : 'completed'}\n`);
      }

      if (!args[2]?.endsWith(`${NEW_HEAD}/check-runs`) || asked === 0) {
        return answer;
      }

      const after = (name: string): object =>
        asked === 2 && name === failsAfter ? failedNow : passed;
      const rows = [
        isHung ? running('test', '99') : {...failed, ...after('test')},
        {...build, ...after('build'), id: 20 + asked},
      ];

      return ok(rows.map((row) => JSON.stringify(row)).join('\n'));
    };

    return world;
  };

  test('gets its rerun when it first fails after its run was restarted for a hung check', async () => {
    const {context, ghRuns} = restartedThenFailing('build');

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect(ghRuns()).toEqual([
      'rerun 99 --failed',
      'cancel 99',
      'rerun 99',
      'rerun 99 --failed',
    ]);
    expect(context.state.findings).toEqual([]);
  });

  test('gets a second rerun when it fails again after its run was restarted', async () => {
    const {context, ghRuns} = restartedThenFailing('test');

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect(ghRuns()).toEqual([
      'rerun 99 --failed',
      'cancel 99',
      'rerun 99',
      'rerun 99 --failed',
    ]);
    expect(context.state.findings).toEqual([]);
  });

  test('is a Critical finding when it fails again, with no second rerun', async () => {
    const {context, ghRuns} = stuckOn([failed], [4, 4, 0], {
      isEnded: true,
    });

    await expect(waitForCi(context)).resolves.toMatchObject({
      findings: [{file: 'test', severity: 'Critical'}],
      kind: 'new-failures',
    });
    expect(ghRuns()).toEqual(['rerun 99 --failed']);
  });

  test('tells the next fix that an earlier fix of the check did not cure it', async () => {
    const {context} = stuckOn([failed], [4, 4], {isEnded: true});

    context.state.findings = [
      {file: 'test', outcome: 'fixed', source: 'ci'},
    ] as typeof context.state.findings;

    const result = await waitForCi(context);

    expect(result).toMatchObject({
      findings: [
        {
          failure_scenario: expect.stringMatching(
            /^An earlier fix of this audit was to repair this check, and it still fails/u
          ) as string,
        },
      ],
    });
  });

  test('tells the next fix the same when a review reopened the finding the earlier fix took', async () => {
    const {context} = stuckOn([failed], [4, 4], {isEnded: true});

    context.state.findings = [
      {file: 'test', fixCommit: 'c1', outcome: 'open', source: 'ci'},
    ] as typeof context.state.findings;

    const result = await waitForCi(context);

    expect(result).toMatchObject({
      findings: [
        {
          failure_scenario: expect.stringMatching(
            /^An earlier fix of this audit was to repair this check, and it still fails/u
          ) as string,
        },
      ],
    });
  });

  test('says nothing of an earlier fix when the check has passed since it', async () => {
    const {context} = stuckOn([failed], [4, 4], {isEnded: true});

    context.state.findings = [
      {file: 'test', outcome: 'fixed', source: 'ci'},
    ] as typeof context.state.findings;
    context.state.ciRead = {head: OLD_HEAD, result: {kind: 'green'}};

    const result = await waitForCi(context);

    expect(result).toMatchObject({
      findings: [
        {
          failure_scenario: expect.not.stringMatching(
            /An earlier fix of this audit/u
          ) as string,
        },
      ],
    });
  });

  test('is judged as it stands when GitHub refuses the rerun', async () => {
    const {context} = stuckOn([failed], [4, 0], {
      isEnded: true,
      isRerunRefused: true,
    });

    await expect(waitForCi(context)).resolves.toMatchObject({
      findings: [{file: 'test'}],
      kind: 'new-failures',
    });
  });
});
