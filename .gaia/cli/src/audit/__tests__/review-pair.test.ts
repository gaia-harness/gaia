import {describe, expect, test} from 'vitest';
import path from 'node:path';
import {loadTapes} from '../../audit-floor/load.js';
import {scoreRule} from '../../audit-floor/score.js';
import type {LabelRow} from '../../audit-floor/score.js';
import type {AuditStop} from '../audit-stop.js';
import type {CallResult} from '../model.js';
import {runReviewPair} from '../review-pair.js';
import type {FlowContext, StepCall} from '../state.js';
import {callResult} from './challenge-fixtures.js';
import {deferred} from './deferred.js';
import {fail} from './fake-effects.js';
import type {FakeEffects} from './fake-effects.js';
import {flowContext, newWorld, SCRATCH, worldEffects} from './fix-world.js';

const CALL = {label: 'Review', step: 'review'};

const TAPES = path.resolve(
  import.meta.dirname,
  '../../../test-fixtures/audit-floor/tapes'
);

const reviewed = (summary: string): CallResult =>
  callResult({
    result: JSON.stringify([{file: 'src/a.ts', line: 3, summary}]),
  });

const RATE_LIMITED = callResult({isOk: false, isRateLimited: true});

/** Two calls, each answered by its own function. */
const pairContext = (answers: {
  prReview: (effects: FakeEffects) => Promise<CallResult>;
  review: () => Promise<CallResult>;
}): FlowContext => {
  const effects = worldEffects(newWorld());
  const call: StepCall = async ({kind}) =>
    kind === 'pr-review' ? answers.prReview(effects) : answers.review();

  return flowContext(effects, call);
};

const prReviewed =
  (summary: string) =>
  async (effects: FakeEffects): Promise<CallResult> => {
    effects.files.set(
      `${SCRATCH}/pr-review.json`,
      JSON.stringify([{file: 'src/b.ts', line: 7, summary}])
    );

    return callResult({});
  };

const summaries = ({state}: FlowContext): string[] =>
  state.findings.map(({summary}) => summary);

describe('runReviewPair', () => {
  test('both calls run at once, and both sets are recorded, the first review first', async () => {
    const reviewStart = deferred();
    const prReviewStart = deferred();
    // Each answers only once the other has started, so one after the other hangs.
    const context = pairContext({
      prReview: async (effects) => {
        prReviewStart.resolve(undefined);
        await reviewStart.promise;

        return prReviewed('from the PR review')(effects);
      },
      review: async () => {
        reviewStart.resolve(undefined);
        await prReviewStart.promise;

        return reviewed('from the review');
      },
    });

    await runReviewPair(context, CALL, 'base...HEAD');

    expect(summaries(context)).toEqual([
      'from the review',
      'from the PR review',
    ]);
    expect(context.state.reviewedHead).toBe(context.preAuditHead);
    expect(context.state.hasPrReviewRun).toBe(true);
  });

  test('a PR review with no answer parks, and the first review is kept', async () => {
    const context = pairContext({
      prReview: async () => callResult({}),
      review: async () => reviewed('kept'),
    });

    await expect(runReviewPair(context, CALL, 'base...HEAD')).rejects.toThrow(
      'the PR reviewer left no findings array after a retry'
    );
    expect(summaries(context)).toEqual(['kept']);
    expect(context.state.reviewedHead).toBe(context.preAuditHead);
    expect(context.state.hasPrReviewRun).toBeUndefined();
    expect(context.state.prReviewedHead).toBeUndefined();
  });

  test('a tree the PR reviewer changed is told to the first review as not its own, and leaves the head unreviewed', async () => {
    let isBlamedOnPrReview: boolean | undefined;
    const effects = worldEffects(newWorld());
    const {run} = effects;

    effects.run = (command, args, options) =>
      args.includes('compare') ? fail() : run(command, args, options);

    const context = flowContext(effects, async ({beside, kind}) => {
      if (kind === 'pr-review') return callResult({});

      const [settled] = await Promise.allSettled([beside?.settled]);

      isBlamedOnPrReview =
        settled.status === 'rejected' &&
        beside?.isOwnTreeChange?.(settled.reason);

      return reviewed('kept');
    });

    await expect(runReviewPair(context, CALL, 'base...HEAD')).rejects.toThrow(
      'the PR reviewer changed the tree'
    );
    expect(isBlamedOnPrReview).toBe(true);
    expect(summaries(context)).toEqual(['kept']);
    expect(context.state.reviewedHead).toBeUndefined();
  });

  test("a test judge beside the pair is no change of the PR reviewer's, and the first review waits for it", async () => {
    const judging = Promise.reject(new Error('the judge changed the tree'));
    const effects = worldEffects(newWorld());
    const seen: unknown[] = [];

    judging.catch(() => {});

    const context: FlowContext = {
      ...flowContext(effects, async ({beside, kind}) => {
        if (kind === 'pr-review')
          return prReviewed('from the PR review')(effects);

        const failure: unknown = await beside?.settled.catch(
          (error: unknown) => error
        );

        seen.push(failure, beside?.isOwnTreeChange?.(failure));

        return reviewed('from the review');
      }),
      beside: {
        files: ['/audit/test-judge/verdicts.json'],
        isOwnTreeChange: () => true,
        settled: judging,
        treeBefore: '',
      },
    };

    await runReviewPair(context, CALL, 'base...HEAD');

    expect(seen).toEqual([new Error('the judge changed the tree'), true]);
    expect(
      effects.runs.find(({args}) => args.includes('snapshot'))?.args
    ).toContain('/audit/test-judge/verdicts.json');
  });

  test('a first review with no answer parks, and the PR review is kept', async () => {
    const context = pairContext({
      prReview: prReviewed('kept'),
      review: async () => callResult({result: 'nothing readable'}),
    });

    await expect(runReviewPair(context, CALL, 'base...HEAD')).rejects.toThrow(
      'review: the review returned no findings list twice'
    );
    expect(summaries(context)).toEqual(['kept']);
    expect(context.state.reviewedHead).toBeUndefined();
    expect(context.state.hasPrReviewRun).toBe(true);
  });

  test('when both fail, a rate limit is what stops the run', async () => {
    const context = pairContext({
      prReview: async () => RATE_LIMITED,
      review: async () => callResult({result: 'nothing readable'}),
    });

    await expect(
      runReviewPair(context, CALL, 'base...HEAD')
    ).rejects.toMatchObject({
      verdict: 'interrupted',
    } satisfies Partial<AuditStop>);
  });
});

describe('a narrow run whose first review answers beside the PR review', () => {
  const SINCE = 'head-0';
  const SECURITY = {
    file: 'src/a.ts',
    line: 3,
    security: true,
    severity: 'Major',
    summary: 'the token is logged',
  };

  /** Runs the pair; `reads` tells for each PR review call whether it was narrowed. */
  const runNarrow = async ({
    isNarrowed = true,
    prReviews,
    review,
  }: {
    isNarrowed?: boolean;
    prReviews: readonly (object[] | undefined)[];
    review: object[];
  }): Promise<{
    context: FlowContext;
    error: unknown;
    reads: string[];
    steps: string[];
  }> => {
    const effects = worldEffects(newWorld({fixChanged: ['src/a.ts']}));
    const reads: string[] = [];
    const steps = new Set<string>();

    const call: StepCall = async ({kind, prompt, step}) => {
      if (kind !== 'pr-review') {
        return callResult({result: JSON.stringify(review)});
      }

      const answer = prReviews[reads.length];

      steps.add(step);
      reads.push(prompt.includes('prior-findings.json') ? 'narrow' : 'whole');

      const file = `${SCRATCH}/pr-review.json`;

      if (answer === undefined) effects.files.delete(file);
      else effects.files.set(file, JSON.stringify(answer));

      return callResult({});
    };
    const context = flowContext(effects, call);

    context.state.tier = {
      ancestor: SINCE,
      isSpecialistSeed: true,
      paths: ['src/a.ts'],
      priorFindings: [],
      prReviewedHead: isNarrowed ? SINCE : undefined,
      reason: 'changes since head-0',
      tier: 'delta',
    };

    const error = await runReviewPair(context, CALL, 'base...HEAD').then(
      () => undefined,
      (error_: unknown) => error_
    );

    // A step that ran twice would overwrite its own call files.
    expect(steps.size).toBe(reads.length);

    return {context, error, reads, steps: [...steps]};
  };

  test('a security finding of the first review has the whole pull request read again', async () => {
    const {context, error, reads} = await runNarrow({
      prReviews: [
        [{file: 'src/a.ts', line: 9, summary: 'in the changes'}],
        [{file: 'src/old.ts', line: 2, summary: 'outside the changes'}],
      ],
      review: [SECURITY],
    });

    expect(error).toBeUndefined();
    expect(reads).toEqual(['narrow', 'whole']);
    expect(summaries(context)).toEqual([
      'the token is logged',
      'in the changes',
      'outside the changes',
    ]);
    // The reliability floor takes a finding's step from its source.
    expect(context.state.findings.map(({source}) => source)).toEqual([
      'review',
      'pr-review',
      'pr-review-whole',
    ]);
  });

  test('the reliability floor scores the second read as a whole-branch review', async () => {
    const {steps} = await runNarrow({
      prReviews: [[], []],
      review: [SECURITY],
    });
    const tapes = loadTapes(TAPES);
    // A line no narrowed review shows, raised by the second read in each run.
    const rows = tapes.map(({run}, index): LabelRow => ({
      file: 'no/such/file',
      id: `row-${index}`,
      label: 'real',
      occurrences: [
        {line: 1, run, severity: 'Major', step: steps.at(-1) ?? ''},
      ],
      pr: 1,
      status: 'agreed',
    }));
    const machinery = path.resolve(import.meta.dirname, '../../../../..');

    expect(tapes.length).toBeGreaterThan(0);
    expect(scoreRule('driver', {machinery, rows, tapes})).toMatchObject({
      dropped: [],
      unscored: [],
      untaped: [],
    });
  });

  test('that second read parks when it gives no answer, and keeps the first', async () => {
    const {context, error, reads} = await runNarrow({
      prReviews: [
        [{file: 'src/a.ts', line: 9, summary: 'in the changes'}],
        undefined,
        undefined,
      ],
      review: [SECURITY],
    });

    expect(error).toMatchObject({
      message: 'the PR reviewer left no findings array after a retry',
      verdict: 'parked',
    });
    expect(reads).toEqual(['narrow', 'whole', 'whole']);
    expect(summaries(context)).toEqual([
      'the token is logged',
      'in the changes',
    ]);
  });

  test.each([
    [
      'the first review raises no security finding',
      {prReviews: [[]], review: [{...SECURITY, security: false, summary: 'x'}]},
      ['narrow'],
    ],
    [
      'only the PR review raises one',
      {prReviews: [[SECURITY]], review: []},
      ['narrow'],
    ],
    [
      'the PR review already read the whole pull request',
      {isNarrowed: false, prReviews: [[]], review: [SECURITY]},
      ['whole'],
    ],
  ])('the PR review runs once when %s', async (_kind, run, expected) => {
    const {error, reads} = await runNarrow(run);

    expect(error).toBeUndefined();
    expect(reads).toEqual(expected);
  });
});
