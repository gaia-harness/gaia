/** The full test suite a fix owes, beside the fix review and through to the run's end. */
import {describe, expect, test} from 'vitest';
import type {AuditStop} from '../audit-stop.js';
import {FixAbandoned} from '../fix-abandoned.js';
import {runSuite} from '../suite.js';
import {deferred} from './deferred.js';
import type {FakeEffects} from './fake-effects.js';
import {ok} from './fake-effects.js';
import {finding} from './fix-world.js';
import {fixesOf, MAJOR, MINOR, stopOf} from './run-harness.js';
import {OWED_FILE, suiteFinding, suiteHarness} from './suite-harness.js';
import type {SuiteAnswer} from './suite-harness.js';

/** The files a run leaves when it stops while its suite runs. */
const stoppedRun = async (): Promise<Map<string, string>> => {
  const run = suiteHarness({reviews: {review: [MAJOR]}}, ['stopped']);

  expect(await stopOf(run)).toMatchObject({verdict: 'interrupted'});

  return (run.context.effects as FakeEffects).files;
};

// Two Minors whose shared last-round fix leaves both open: abandoned, or
// standing when `isShared`.
const retryMinorsAlone = async (
  isShared: boolean
): Promise<{
  fixed: [string, string[]][];
  offered: (readonly string[] | undefined)[];
}> => {
  const minors = [MINOR, {...MINOR, line: 40}];
  const run = suiteHarness(
    {
      reviews: {
        'fix-review-1': [MAJOR],
        'fix-review-2': minors,
        review: [MAJOR],
      },
    },
    []
  );
  const {runFix} = run.steps;
  const fixed: [string, string[]][] = [];
  const offered: (readonly string[] | undefined)[] = [];
  const effects = run.context.effects as FakeEffects;
  const {files, run: runCommand} = effects;
  const {machineryRoot} = run.context;

  run.context.isUnacceptedAuthored = () => true;
  // The scoped fix review, which re-checks what a later retry claims.
  files.set(
    `${machineryRoot}/.gaia/audit/prompts/review-delta.md`,
    'Review the delta.'
  );
  effects.run = (command, args, options) =>
    args.includes('--name-only') ?
      ok('src/a.ts\0')
    : runCommand(command, args, options);

  run.steps.runFix = async (...args) => {
    fixed.push([args[1], args[2].map(({id}) => id)]);

    if (args[1].startsWith('last-round-retry')) {
      offered.push(...args[2].map((entry) => args[3]?.earlierPathsOf?.(entry)));
    }

    const outcome = await runFix(...args);

    if (args[1] !== 'last-round') return outcome;

    for (const entry of args[2]) {
      entry.outcome = 'open';
      entry.notes.push('fix 1 failed: the gate failed');
    }

    if (isShared) return outcome;

    return {
      ...outcome,
      abandoned: new FixAbandoned('the gate failed', 'the gate failed'),
      isCommitted: false,
    };
  };

  await stopOf(run);

  return {fixed, offered};
};

describe('the suite beside a fix review', () => {
  test('both run at once, and what each found is read', async () => {
    const run = suiteHarness(
      {reviews: {'fix-review-1': [MAJOR], review: [MAJOR]}},
      ['fail']
    );
    const suiteStart = deferred();
    const reviewStart = deferred();
    const {runReview, runSuite: answerSuite} = run.steps;

    // Each answers only once the other has started, so one after the other hangs.
    run.steps.runSuite = async (...args) => {
      suiteStart.resolve(undefined);
      await reviewStart.promise;

      return answerSuite(...args);
    };

    run.steps.runReview = async (...args) => {
      if (args[1].step === 'fix-review-1') {
        reviewStart.resolve(undefined);
        await suiteStart.promise;
      }

      return runReview(...args);
    };

    expect(await stopOf(run)).toBeUndefined();
    expect(
      run.context.state.findings.map(({outcome, source}) => [source, outcome])
    ).toEqual([
      ['review', 'fixed'],
      ['fix-review-1', 'fixed'],
      ['test-suite', 'fixed'],
    ]);
  });

  test('a failure alone still gets a fix round', async () => {
    const run = suiteHarness({reviews: {review: [MAJOR]}}, ['fail', 'pass']);

    expect(await stopOf(run)).toBeUndefined();
    expect(fixesOf(run.log)).toEqual(['fix review', 'fix fix-review-1']);
    expect(suiteFinding(run)?.outcome).toBe('fixed');
  });

  test('when the review fails, the suite result is still recorded', async () => {
    const run = suiteHarness({reviews: {review: [MAJOR]}}, ['pass']);
    const {runReview} = run.steps;

    run.steps.runReview = async (...args) => {
      if (args[1].step === 'fix-review-1') throw new Error('no answer');

      return runReview(...args);
    };

    expect(await stopOf(run)).toMatchObject({message: 'no answer'});
    expect((run.context.effects as FakeEffects).files.get(OWED_FILE)).toBe(
      'settled\n'
    );
  });

  // The fixes are the round's, the one after its first fix review, the last
  // round's and the one repair after it.
  test.each<{
    ending: string | undefined;
    fixes: number;
    suites: SuiteAnswer[];
  }>([
    {ending: undefined, fixes: 1, suites: ['pass']},
    {ending: undefined, fixes: 3, suites: ['fail', 'fail', 'pass']},
    {ending: undefined, fixes: 4, suites: ['fail', 'fail', 'fail', 'pass']},
    {
      ending: 'the full test suite still fails after its repair',
      fixes: 4,
      suites: ['fail', 'fail', 'fail', 'fail'],
    },
    {ending: undefined, fixes: 1, suites: ['timeout', 'pass']},
    {ending: undefined, fixes: 2, suites: ['timeout', 'fail', 'pass']},
    {ending: undefined, fixes: 2, suites: ['timeout', 'timeout', 'pass']},
  ])(
    'suites that answer $suites take $fixes fixes and end with $ending',
    async ({ending, fixes, suites}) => {
      const run = suiteHarness({reviews: {review: [MAJOR]}}, suites);
      const stop = await stopOf(run);

      expect(fixesOf(run.log)).toHaveLength(fixes);
      // Only a passing suite settles the failure, never a judge.
      expect(run.log.filter((line) => line.startsWith('judge'))).toEqual([]);

      expect((stop as AuditStop | undefined)?.message).toBe(ending);
      expect((stop as AuditStop | undefined)?.stopping ?? []).toEqual([]);
    }
  );

  test('the review checks the tree against how it stood before the suite started', async () => {
    const run = suiteHarness({reviews: {review: [MAJOR]}}, []);
    const effects = run.context.effects as FakeEffects;
    const {run: runCommand} = effects;
    const {runReview, runSuite: answerSuite} = run.steps;
    let status = '';
    let treeBefore: string | undefined;

    effects.run = (command, args, options) =>
      args.includes('--porcelain') ?
        ok(status)
      : runCommand(command, args, options);

    run.steps.runSuite = async (...args) => {
      status = '?? tmp';

      return answerSuite(...args);
    };

    run.steps.runReview = async (...args) => {
      if (args[1].step === 'fix-review-1') {
        treeBefore = args[0].beside?.treeBefore;
      }

      return runReview(...args);
    };

    await stopOf(run);

    expect(treeBefore).toContain('c1');
    expect(treeBefore).not.toContain('tmp');
  });

  test('Minors first tried together in the last round are each retried alone', async () => {
    const {fixed, offered} = await retryMinorsAlone(false);

    expect(fixed.slice(-2)).toEqual([
      ['last-round-retry-1', ['fix-review-2#1']],
      ['last-round-retry-2', ['fix-review-2#2']],
    ]);
    // The second retry may claim what the first one committed.
    expect(offered).toEqual([[], ['src/a.ts']]);
  });

  test('a retry may claim what a standing shared fix committed', async () => {
    const {offered} = await retryMinorsAlone(true);

    expect(offered).toEqual([['src/a.ts'], ['src/a.ts']]);
  });

  test('a suite that changes the tree does not cost the review beside it', async () => {
    const run = suiteHarness({reviews: {review: [MAJOR]}}, []);
    let isKept: boolean | undefined;
    const {runReview} = run.steps;

    // The park `runSuite` throws, as the review's own tree check receives it.
    run.steps.runSuite = async (context) => {
      let status = '';

      return runSuite(
        {
          ...context,
          effects: {
            ...context.effects,
            run: (command, args, options) => {
              if (!args.includes('--porcelain')) {
                return context.effects.run(command, args, options);
              }

              const answer = ok(status);
              status = '?? left.txt\0';

              return answer;
            },
          },
        },
        'x'
      );
    };

    run.steps.runReview = async (...args) => {
      const {beside} = args[0];

      if (args[1].step === 'fix-review-1' && beside !== undefined) {
        isKept = await Promise.resolve(beside.settled).then(
          () => false,
          (error: unknown) => beside.isOwnTreeChange?.(error)
        );
      }

      return runReview(...args);
    };

    await stopOf(run);

    expect(isKept).toBe(true);
  });

  test('a suite that timed out runs again only after the review beside it', async () => {
    const run = suiteHarness({reviews: {review: [MAJOR]}}, ['timeout', 'pass']);

    await stopOf(run);

    const from = run.log.indexOf('fix review') + 1;

    expect(run.log.slice(from, from + 3)).toEqual([
      'suite fix-review-1',
      'review fix-review-1 c0...c1',
      'suite fix-review-1-again',
    ]);
  });

  test('a repair of the suite after the final gate has that gate run again', async () => {
    const run = suiteHarness({}, ['fail', 'pass']);
    const {repairFinalGate} = run.steps;
    let gates = 0;

    // The first final gate commits a repair, whose fix review the suite runs beside.
    run.steps.repairFinalGate = async (context) => {
      gates += 1;

      if (gates > 1) return repairFinalGate(context);

      run.log.push('final gate');

      return run.steps.runFix(context, 'final-gate-repair', [
        finding({id: 'final-gate#1', source: 'final-gate'}),
      ]);
    };

    expect(await stopOf(run)).toBeUndefined();
    expect(
      run.log.filter((line) => /^(?:final gate|fix test-suite)$/u.test(line))
    ).toEqual(['final gate', 'fix test-suite', 'final gate']);
  });

  test('a failing suite whose repair commits nothing parks the run', async () => {
    const run = suiteHarness({reviews: {review: [MAJOR]}}, [
      'fail',
      'fail',
      'fail',
    ]);
    const {runFix} = run.steps;

    run.steps.runFix = async (...args) => {
      if (args[1] !== 'test-suite') return runFix(...args);

      // The fixer disputed it, and the brief check agreed.
      for (const entry of args[2]) entry.outcome = 'disputed';

      return {after: 'c3', before: 'c3', heldOut: [], isCommitted: false};
    };

    expect(await stopOf(run)).toMatchObject({verdict: 'parked'});
    // Left open, so the comment lists it as blocking the merge.
    expect(suiteFinding(run)?.outcome).toBe('open');
  });
});

describe('a run stopped before its suite passed', () => {
  test.each<{ending: string | undefined; suites: SuiteAnswer[]}>([
    {ending: undefined, suites: ['pass']},
    {
      ending: 'the full test suite still fails after its repair',
      suites: ['fail', 'fail'],
    },
  ])(
    'the next run finds nothing to fix, runs the suite ($suites) and ends with $ending',
    async ({ending, suites}) => {
      const files = await stoppedRun();
      const next = suiteHarness({}, suites);

      (next.context.effects as FakeEffects).files.set(
        OWED_FILE,
        files.get(OWED_FILE) ?? ''
      );

      const stop = await stopOf(next);

      expect(next.log).toContain('suite due');
      expect((stop as Error | undefined)?.message).toBe(ending);
    }
  );
});
