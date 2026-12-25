/**
 * The first review and the PR review at the same time, on the same head.
 * Neither records a finding until both have settled: the first review's own
 * would change the audit's state, and a security one a file the PR review's
 * guard watches, while the PR review still runs.
 */
import {readPrReview, recordPrReview} from './pr-review.js';
import {readReview, recordReview, reviewCallSteps} from './run-review.js';
import type {ReviewCall} from './run-review.js';
import {fulfilledOrThrow} from './side-by-side.js';
import type {Finding, FlowContext} from './state.js';
import {snapshotTree} from './tree-check.js';

/** Both reviews' findings, in the order they are recorded. */
export type ReviewPair = {prReview: Finding[]; review: Finding[]};

/**
 * Runs both reviews and records what each found. When one fails the other still
 * runs to its end and its findings are kept, then the run stops on the failure.
 */
export const runReviewPair = async (
  context: FlowContext,
  call: ReviewCall,
  range: string
): Promise<ReviewPair> => {
  const treeBefore = snapshotTree(context.effects, context.root);
  const prReviewing = readPrReview(context, reviewCallSteps(call.step));
  const [review, prReview] = await Promise.allSettled([
    readReview(
      {...context, beside: {settled: prReviewing, treeBefore}},
      call,
      range
    ),
    prReviewing,
  ]);
  // In this order, so the PR review's findings are matched against the first review's.
  const reviewFindings =
    review.status === 'fulfilled' ? recordReview(context, review.value) : [];
  const prReviewFindings =
    prReview.status === 'fulfilled' ?
      recordPrReview(context, prReview.value)
    : [];

  if (review.status === 'fulfilled') {
    context.state.reviewedHead = context.preAuditHead;
  }

  fulfilledOrThrow(context, [
    review,
    prReview.status === 'fulfilled' && prReview.value.stop !== undefined ?
      {reason: prReview.value.stop, status: 'rejected'}
    : prReview,
  ]);

  return {prReview: prReviewFindings, review: reviewFindings};
};
