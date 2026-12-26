/** The steps that run side by side, for a scripted flow whose test is not about them. */
import type {FlowSteps} from '../flow-steps.js';
import {git} from '../step-helpers.js';

type Reviews = Pick<FlowSteps, 'runPrReview' | 'runReview'>;

/**
 * The review pair is made of the two reviews `reviews` gives, read at the call
 * so a test can replace one; the wording check finds nothing; the suite passes.
 */
export const sideBySideSteps = (
  reviews: () => Reviews
): Pick<FlowSteps, 'readProse' | 'runReviewPair' | 'runSuite'> => ({
  readProse: async (_context, {range, step}) => ({
    neighboursFile: '',
    range,
    reported: [],
    step,
  }),
  runReviewPair: async (context, call, range) => {
    const {runPrReview, runReview} = reviews();
    const review = await runReview(context, call, range);

    context.state.reviewedHead = context.preAuditHead;

    return {prReview: await runPrReview(context), review};
  },
  runSuite: async (context) => ({
    head: git(context, 'rev-parse', 'HEAD').stdout.trim(),
    isPassing: true,
    isTimedOut: false,
    logFile: 'suite.log',
  }),
});
