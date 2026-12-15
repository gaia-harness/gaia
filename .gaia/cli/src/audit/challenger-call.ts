/** One challenger call, retried once on a failure or a rate limit. */
import type {CallResult, CallSpec} from './model.js';
import {AuditStop} from './model.js';
import type {FlowContext} from './state.js';
import {sleep} from './step-helpers.js';

// A per-minute limit clears within the minute, so one wait of a minute
// separates a burst from a real usage cut.
const RATE_LIMIT_RETRY_MILLISECONDS = 60_000;

type StepSpec = Omit<CallSpec, 'deadlineSeconds'>;

// A failed call is no verdict, so it is never read as one. The one retry
// covers a rate limit and a failure alike: never a retry of a retry.
const isFailedCall = (result: CallResult): boolean =>
  !result.isOk || result.result.trim() === '';

/** The challenger's reply, or undefined when its call failed twice. */
export const callChallenger = async (
  context: FlowContext,
  spec: StepSpec
): Promise<string | undefined> => {
  const first = await context.call(spec);

  if (!first.isRateLimited && !isFailedCall(first)) return first.result;

  if (first.isRateLimited) await sleep(context, RATE_LIMIT_RETRY_MILLISECONDS);

  const second = await context.call({
    ...spec,
    label: `${spec.label} (retry)`,
    step: `${spec.step}-retry`,
  });

  if (second.isRateLimited) {
    throw new AuditStop('interrupted', `${spec.step} hit a rate limit`);
  }

  return isFailedCall(second) ? undefined : second.result;
};
