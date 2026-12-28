/**
 * The first review and the PR review at the same time, on the same head.
 * Neither records a finding until both have settled: the first review's own
 * would change the audit's state, and a security one a file the PR review's
 * guard watches, while the PR review still runs.
 */
import {AuditStop} from './audit-stop.js';
import {excludeUntracked} from './fix-exclude.js';
import {
  PR_REVIEWER_CHANGED_TREE,
  readPrReview,
  recordKeptFindings,
  recordPrReview,
} from './pr-review.js';
import {readReview, recordReview, reviewCallSteps} from './run-review.js';
import type {ReviewCall} from './run-review.js';
import {holdsSecurity} from './run-security.js';
import {fulfilledOrThrow} from './side-by-side.js';
import type {Finding, FlowContext} from './state.js';
import {snapshotTree} from './tree-check.js';

const isPrReviewerTreeChange = (failure: unknown): boolean =>
  failure instanceof AuditStop && failure.message === PR_REVIEWER_CHANGED_TREE;

/** Both reviews' findings, in the order they are recorded. */
export type ReviewPair = {prReview: Finding[]; review: Finding[]};

/**
 * Runs both reviews and records what each found. When one fails the other still
 * runs to its end and its findings are kept, then the run stops on the failure.
 * A run that holds a security finding reviews the whole pull request, but a PR
 * review beside the first review is narrowed before that one answers: when it
 * raises one, the PR review runs again over the whole pull request.
 */
export const runReviewPair = async (
  context: FlowContext,
  call: ReviewCall,
  range: string
): Promise<ReviewPair> => {
  // The PR review's guard refuses untracked files, and no fix may have hidden them yet.
  excludeUntracked(context);

  const treeBefore = snapshotTree(context.effects, context.root);
  const prReviewing = readPrReview(context, {
    stepsBeside: reviewCallSteps(call.step),
  });
  // The test judge may run beside both.
  const judging = context.beside;
  const othersSettled = Promise.all([prReviewing, judging?.settled]);

  // Read only by a call that found the tree changed; a rejection nobody reads
  // would end the process.
  othersSettled.catch(() => {});

  const [review, prReview] = await Promise.allSettled([
    readReview(
      {
        ...context,
        beside: {
          isOwnTreeChange: (failure) =>
            isPrReviewerTreeChange(failure) ||
            judging?.isOwnTreeChange?.(failure) === true,
          settled: othersSettled,
          treeBefore,
        },
      },
      call,
      range
    ),
    prReviewing,
  ]);
  // In this order, so the PR review's findings are matched against the first review's.
  const reviewFindings =
    review.status === 'fulfilled' ? recordReview(context, review.value) : [];
  const isWidened =
    review.status === 'fulfilled' &&
    prReview.status === 'fulfilled' &&
    prReview.value.isNarrowed &&
    holdsSecurity(context.state.findings);
  const prReviewFindings =
    prReview.status === 'fulfilled' ?
      recordPrReview(context, prReview.value)
    : recordKeptFindings(context, prReview.reason);

  // A first review that may have read the PR reviewer's change keeps its findings,
  // but the head does not count as reviewed.
  if (
    review.status === 'fulfilled' &&
    !(prReview.status === 'rejected' && isPrReviewerTreeChange(prReview.reason))
  ) {
    context.state.reviewedHead = context.preAuditHead;
  }

  // The PR review's first: its change to the tree is what the run stops on.
  fulfilledOrThrow(context, [
    prReview.status === 'fulfilled' && prReview.value.stop !== undefined ?
      {reason: prReview.value.stop, status: 'rejected'}
    : prReview,
    review,
  ]);

  if (isWidened) {
    const whole = await readPrReview(context, {step: 'pr-review-whole'}).catch(
      (error: unknown) => {
        recordKeptFindings(context, error);

        throw error;
      }
    );

    prReviewFindings.push(...recordPrReview(context, whole));

    if (whole.stop !== undefined) throw whole.stop;
  }

  return {prReview: prReviewFindings, review: reviewFindings};
};
