/** One rerun of a CI check: one still unfinished when the wait gives up, and one that failed. */
import {describe, expect, test, vi} from 'vitest';
import {waitForCi} from '../ci.js';
import type {FlowContext} from '../state.js';
import {instantSleeps, NEW_HEAD, OLD_HEAD, setup} from './ci-fixture.js';
import type {FakeEffects} from './fake-effects.js';
import {fail, ok} from './fake-effects.js';

vi.mock('../review.js', () => ({
  addFindings: (_context: unknown, source: string, raw: object[]) =>
    raw.map((entry, index) => ({...entry, id: `${source}#${index + 1}`})),
}));

const running = (name: string, id: string): object => ({
  app: 'github-actions',
  name,
  state: null,
  status: 'in_progress',
  url: `https://github.com/o/r/actions/runs/${id}/job/1`,
});

/** A wait that exits with each of `waits` in turn, over `runs` on the audited head. */
const stuckOn = (
  runs: object[],
  waits: number[],
  {
    isCancelSlow = false,
    isEnded = false,
    isRerunHung = false,
    isRerunRefused = false,
    required,
  }: {
    /** The cancelled run still reads as going when the wait for its end is over. */
    isCancelSlow?: boolean;
    /** The run has ended before anything is asked of it. */
    isEnded?: boolean;
    /** The new attempt never ends. */
    isRerunHung?: boolean;
    isRerunRefused?: boolean;
    required?: string[];
  } = {}
): {context: FlowContext; effects: FakeEffects; ghRuns: () => string[]} => {
  const {context, effects} = setup({
    heads: {
      [NEW_HEAD]: {runs},
      [OLD_HEAD]: {runs: [{name: 'test', state: 'success', url: ''}]},
    },
    required,
    wait: {exitCode: 0},
  });
  const {run} = effects;
  const rerun = new Set<string>();
  const cancelled = new Set<string>();

  instantSleeps(effects);
  effects.runAsync = async () => ({
    exitCode: waits.shift() ?? 0,
    stderr: '',
    stdout: '',
  });

  effects.run = (command, args, options) => {
    const answer = run(command, args, options);

    if (command !== 'gh' || args[0] !== 'run') return answer;

    const id = args[2] ?? '';

    if (args[1] === 'rerun') {
      if (isRerunRefused) return fail('not allowed');

      rerun.add(id);
    }

    if (args[1] === 'cancel') cancelled.add(id);

    if (!rerun.has(id)) {
      return ok(
        isEnded || (cancelled.has(id) && !isCancelSlow) ?
          '1 completed\n'
        : '1 in_progress\n'
      );
    }

    return ok(isRerunHung ? '2 in_progress\n' : '2 completed\n');
  };

  return {
    context,
    effects,
    ghRuns: () =>
      effects.runs
        .filter(
          ({args, command}) =>
            command === 'gh' &&
            args[0] === 'run' &&
            ['cancel', 'rerun'].includes(args[1] ?? '')
        )
        .map(({args}) => args.slice(1).join(' ')),
  };
};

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
