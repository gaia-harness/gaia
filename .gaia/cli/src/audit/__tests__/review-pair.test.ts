import {describe, expect, test} from 'vitest';
import type {AuditStop, CallResult} from '../model.js';
import {runReviewPair} from '../review-pair.js';
import type {FlowContext, StepCall} from '../state.js';
import {callResult} from './challenge-fixtures.js';
import {deferred} from './deferred.js';
import type {FakeEffects} from './fake-effects.js';
import {flowContext, newWorld, SCRATCH, worldEffects} from './fix-world.js';

const CALL = {label: 'Review', step: 'review'};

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
