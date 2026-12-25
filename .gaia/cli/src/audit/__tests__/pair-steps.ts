/** The review pair of a scripted flow, made of the two reviews it scripts already. */
import type {FlowSteps} from '../flow-steps.js';

type Reviews = Pick<FlowSteps, 'runPrReview' | 'runReview'>;

export const pairOf =
  (steps: Reviews): FlowSteps['runReviewPair'] =>
  async (context, call, range) => {
    const review = await steps.runReview(context, call, range);

    context.state.reviewedHead = context.preAuditHead;

    return {prReview: await steps.runPrReview(context), review};
  };
