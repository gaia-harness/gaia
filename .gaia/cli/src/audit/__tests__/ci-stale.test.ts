/** A required check GitHub never marks completed although its Actions run has ended. */
import {describe, expect, test, vi} from 'vitest';
import {waitForCi} from '../ci.js';
import {NEW_HEAD} from './ci-fixture.js';
import {stuckOn} from './ci-rerun-fixture.js';
import {ok} from './fake-effects.js';

vi.mock('../review.js', () => ({
  addFindings: (_context: unknown, source: string, raw: object[]) =>
    raw.map((entry, index) => ({...entry, id: `${source}#${index + 1}`})),
}));

const row = (
  name: string,
  run: number,
  overrides: Record<string, unknown> = {}
): object => ({
  app: 'github-actions',
  id: run,
  name,
  state: 'success',
  status: 'completed',
  url: `https://github.com/o/r/actions/runs/${run}/job/${run}1`,
  ...overrides,
});

// As GitHub left it: a conclusion, and a status that never completes.
const STALE = row('test', 99, {status: 'in_progress'});

const eventsOf = ({context}: ReturnType<typeof stuckOn>): string =>
  context.effects.readFile(`${context.auditFolder}/events.jsonl`) ?? '';

// After the rows have been read once, or a job restarted, they read as `next`.
const changing = (
  first: object[],
  next: object[],
  {afterRerun}: {afterRerun: boolean}
): ReturnType<typeof stuckOn> => {
  const world = stuckOn(first, [7, 7, 0], {
    isEnded: true,
    required: ['test', 'lint'],
  });
  const {effects} = world;
  const {run} = effects;
  let reads = 0;

  effects.run = (command, args, options) => {
    const answer = run(command, args, options);

    if (!args[2]?.endsWith(`${NEW_HEAD}/check-runs`)) return answer;

    reads += 1;

    const isChanged = afterRerun ? world.ghRuns().length > 0 : reads > 1;

    return isChanged ?
        ok(next.map((entry) => JSON.stringify(entry)).join('\n'))
      : answer;
  };

  return world;
};

describe('waitForCi, after the wait script finds a stale check', () => {
  test('starts its job again, says so, and takes the new result', async () => {
    const world = stuckOn([STALE], [7, 0], {isEnded: true});
    const stages: string[] = [];

    world.context.stage = (name) => stages.push(name);

    await expect(waitForCi(world.context)).resolves.toEqual({kind: 'green'});
    expect(world.ghRuns()).toEqual(['rerun --job 991']);
    expect(eventsOf(world)).toContain('"kind":"ci-rerun-stale"');
    expect(stages).toEqual([
      'Waiting for CI',
      'Restarting a CI job GitHub left unfinished',
      'Waiting for CI',
    ]);
  });

  test.each([
    ['the new attempt goes stale too', [7, 7, 0], false],
    ['GitHub refuses the rerun', [7, 0], true],
  ])(
    'parks at once, naming the check, its run and the command, when %s',
    async (_title, waits, isRerunRefused) => {
      const {context, ghRuns} = stuckOn([STALE], waits, {
        isEnded: true,
        isRerunRefused,
      });

      await expect(waitForCi(context)).rejects.toMatchObject({
        isUnfinishedOnly: true,
        message: expect.stringMatching(
          /required check test .* run 99 .*`gh run rerun --job 991`/
        ) as string,
        verdict: 'parked',
      });
      expect(ghRuns()).toEqual(['rerun --job 991']);
    }
  );

  test('restarts one job of a run at a time, and the other on a later read', async () => {
    const lint = row('lint', 99, {
      id: 98,
      status: 'in_progress',
      url: 'https://github.com/o/r/actions/runs/99/job/992',
    });
    const {context, ghRuns} = changing(
      [STALE, lint],
      [row('test', 99, {id: 100}), lint],
      {afterRerun: true}
    );

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect(ghRuns()).toEqual(['rerun --job 991', 'rerun --job 992']);
  });

  test('leaves alone a check that finishes between two reads after the wait script stops', async () => {
    const lint = row('lint', 55, {status: 'in_progress'});
    const {context, ghRuns} = changing(
      [STALE, lint],
      [STALE, row('lint', 55)],
      {afterRerun: false}
    );

    await expect(waitForCi(context)).rejects.toThrow('required check test');
    expect(ghRuns()).toEqual(['rerun --job 991']);
  });

  test('starts nothing when the check has finished by the time it looks', async () => {
    const {context, ghRuns} = stuckOn([row('test', 99)], [7, 0], {
      isEnded: true,
    });

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect(ghRuns()).toEqual([]);
  });
});

// The wait script stops at the first failure, so the audit itself waits for the
// checks beside the failed one.
describe('waitForCi, on a check still unfinished beside a failed one', () => {
  const FAILED = row('lint', 55, {state: 'failure'});

  // After the first `readsBefore` reads of the rows, `test` reads as passed.
  const besideFailure = (
    first: object,
    {isEnded, readsBefore}: {isEnded: boolean; readsBefore: number}
  ): ReturnType<typeof stuckOn> => {
    const world = stuckOn([FAILED, first], [4, 0], {
      isEnded,
      required: ['test', 'lint'],
    });
    const {effects} = world;
    const {run} = effects;
    let reads = 0;

    effects.run = (command, args, options) => {
      const answer = run(command, args, options);

      if (args[1] === 'view' && args[2] === '55' && !isEnded) {
        return ok(
          world.ghRuns().includes('rerun 55 --failed') ?
            '2 completed\n'
          : '1 completed\n'
        );
      }

      if (!args[2]?.endsWith(`${NEW_HEAD}/check-runs`)) return answer;

      reads += 1;

      return reads > readsBefore ?
          ok(
            [FAILED, row('test', 99, {id: 100})]
              .map((entry) => JSON.stringify(entry))
              .join('\n')
          )
        : answer;
    };

    return world;
  };

  test.each<[string, object, boolean, number, string[]]>([
    [
      'stale on two reads two minutes apart: its job is started again',
      STALE,
      true,
      5,
      ['rerun --job 991', 'rerun 55 --failed'],
    ],
    [
      'finished before the second read: left alone',
      STALE,
      true,
      4,
      ['rerun 55 --failed'],
    ],
    [
      'really still running: left alone',
      row('test', 99, {state: null, status: 'in_progress'}),
      false,
      5,
      ['rerun 55 --failed'],
    ],
  ])('%s', async (_title, first, isEnded, readsBefore, ghCalls) => {
    const {context, ghRuns} = besideFailure(first, {isEnded, readsBefore});

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect(ghRuns()).toEqual(ghCalls);
  });
});
