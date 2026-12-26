/** One challenger call, tried again once when it fails. */
import type {CallResult, CallSpec} from './model.js';
import type {FlowContext} from './state.js';
import {callStep} from './step-helpers.js';

type StepSpec = Omit<CallSpec, 'deadlineSeconds'>;

// A failed call is no verdict, so it is never read as one.
const isFailedCall = (result: CallResult): boolean =>
  !result.isOk || result.result.trim() === '';

/** The challenger's reply, or undefined when its call failed twice. */
export const callChallenger = async (
  context: FlowContext,
  spec: StepSpec
): Promise<string | undefined> => {
  const first = await callStep(context, spec);

  if (!isFailedCall(first)) return first.result;
  if (first.isRetried === true) return undefined;

  const second = await callStep(context, {
    ...spec,
    isFinalTry: true,
    label: `${spec.label} (retry)`,
    step: `${spec.step}-retry`,
  });

  return isFailedCall(second) ? undefined : second.result;
};
