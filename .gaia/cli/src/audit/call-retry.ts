/**
 * The one retry of a model call that failed for a reason a second try can
 * clear: a rate limit, a call that ran out of time, went silent or died with no
 * result, or files a read-only call left in the tree. A caller with a retry of its own makes none
 * once `isRetried` says this one is spent, so no call is tried more than twice.
 */
import type {CallResult, CallSpec} from './model.js';
import {AuditStop} from './model.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {sleep} from './step-helpers.js';

type RetryClass = 'cut-off' | 'rate-limit' | 'stray-files' | 'timeout';

type RetryContext = Pick<FlowContext, 'auditFolder' | 'effects'> & {
  /** Whether the audit stopped, so a wait ends early and the process can exit. */
  isStopped: () => boolean;
};

type StepSpec = Omit<CallSpec, 'deadlineSeconds'>;

// A limit that names no end is taken for a per-minute one, which clears within
// the minute.
const DEFAULT_LIMIT_WAIT_MILLISECONDS = 60_000;

// As long as most calls may run. A limit that ends later is a usage limit, which
// can be hours or days away: the audit stops as interrupted at once and is run
// again then.
const MAXIMUM_LIMIT_WAIT_MILLISECONDS = 15 * 60_000;

const WAIT_STEP_MILLISECONDS = 5000;

/** The step a second try of `step` runs as. */
export const rerunStep = (step: string): string => `${step}-rerun`;

const waitUnlessStopped = async (
  context: RetryContext,
  milliseconds: number
): Promise<void> => {
  for (
    let left = milliseconds;
    left > 0 && !context.isStopped();
    left -= WAIT_STEP_MILLISECONDS
  ) {
    // eslint-disable-next-line no-await-in-loop -- one wait, in steps short enough to end it when the audit stops
    await sleep(context, Math.min(left, WAIT_STEP_MILLISECONDS));
  }
};

const retryClassOf = (
  spec: StepSpec,
  result: CallResult
): RetryClass | undefined => {
  // A second editor beside a command still running would share its tree.
  if (result.hasSurvivors === true && spec.shape === 'agentWrite') {
    return undefined;
  }

  if (result.isTimedOut === true) {
    return spec.ownsTimeoutRetry === true ? undefined : 'timeout';
  }

  if (result.isRateLimited) return 'rate-limit';

  return result.isCutOff === true && spec.ownsTimeoutRetry !== true ?
      'cut-off'
    : undefined;
};

const limitWait = (context: RetryContext, result: CallResult): number =>
  result.limitResetsAt === undefined ?
    DEFAULT_LIMIT_WAIT_MILLISECONDS
  : Math.max(0, result.limitResetsAt - context.effects.now().getTime());

/**
 * Runs `spec` through `call`, and once more when it failed in a way a second
 * try can clear. The second try's outcome stands, whatever it is: a result the
 * caller reads like any other call's, or the park of a call that left files in
 * the tree twice.
 */
export const callWithRetry = async (
  context: RetryContext,
  spec: StepSpec,
  call: (spec: StepSpec) => Promise<CallResult>
): Promise<CallResult> => {
  if (spec.isFinalTry === true) return call(spec);

  // Undefined when the call left files in the tree, now out of it.
  const first = await call(spec).catch((error: unknown) => {
    if (error instanceof AuditStop && error.isStrayFilesOnly) return undefined;

    throw error;
  });
  const retryClass =
    first === undefined ? 'stray-files' : retryClassOf(spec, first);

  if (first !== undefined && retryClass === undefined) return first;

  const wait =
    first?.isRateLimited === true && retryClass === 'rate-limit' ?
      limitWait(context, first)
    : 0;
  const isTooLong = wait > MAXIMUM_LIMIT_WAIT_MILLISECONDS;

  logEvent(context, {
    isTriedAgain: !isTooLong,
    kind: 'model-retry',
    retryClass,
    step: spec.step,
    waitSeconds: Math.round(wait / 1000),
  });

  if (first !== undefined && isTooLong) return first;

  await waitUnlessStopped(context, wait);

  const second = await call({
    ...spec,
    label: `${spec.label} (rerun)`,
    prompt: spec.prepareRetry?.() ?? spec.prompt,
    step: rerunStep(spec.step),
  });

  return {...second, isRetried: true};
};
