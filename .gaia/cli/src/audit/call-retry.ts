import {AuditStop} from './audit-stop.js';
/**
 * The one retry of a model call that failed for a reason a second try can
 * clear: a rate limit, a call that ran out of time, went silent or died with no
 * result, or files a read-only call left in the tree. A caller with a retry of its own makes none
 * once `isRetried` says this one is spent, so no call is tried more than twice.
 */
import type {CallResult, CallSpec} from './model.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {sleep} from './step-helpers.js';

/** Starts a reading call among others on one tree: beside them, or `isAlone` with none running. */
export type ReadingGroup = <T>(
  isAlone: boolean,
  start: () => Promise<T>
) => Promise<T>;

type RetryClass = 'cut-off' | 'rate-limit' | 'stray-files' | 'timeout';

type RetryContext = Pick<FlowContext, 'auditFolder' | 'effects'> & {
  /** Set for a call that only reads: the group of those that may run with it. */
  group?: ReadingGroup;
  /** Whether the audit stopped, so a wait ends early and the process can exit. */
  isStopped: () => boolean;
  /** Runs a wait as a step the audit's stop waits for and then refuses. */
  track?: (wait: () => Promise<void>) => Promise<void>;
};

/**
 * A group for the reading calls that may run at once on one tree. A file one of
 * them leaves can be found by another, so a second try, which decides whether
 * the run parks, runs with no other call of the group.
 */
export const createReadingGroup = (): ReadingGroup => {
  const running = new Set<Promise<unknown>>();
  let lastAlone: Promise<unknown> | undefined;

  return async (isAlone, start) => {
    if (isAlone) {
      const alone = Promise.allSettled([lastAlone, ...running]).then(start);

      lastAlone = alone;

      try {
        return await alone;
      } finally {
        if (lastAlone === alone) lastAlone = undefined;
      }
    }

    while (lastAlone !== undefined) {
      // eslint-disable-next-line no-await-in-loop -- another lone call can be queued while this one waits
      await Promise.allSettled([lastAlone]);
    }

    const shared = start();

    running.add(shared);

    try {
      return await shared;
    } finally {
      running.delete(shared);
    }
  };
};

type StepSpec = Omit<CallSpec, 'deadlineSeconds'>;

// A limit that names no end is taken for a per-minute one, which clears within
// the minute. A `review` call normally names none (`outputOf`), so its usage
// limit costs one wasted try.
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
  const {group} = context;
  const attempt = async (
    tried: StepSpec,
    isAlone: boolean
  ): Promise<CallResult> =>
    group === undefined ? call(tried) : group(isAlone, async () => call(tried));

  if (spec.isFinalTry === true) return attempt(spec, true);

  // Undefined when the call left files in the tree, now out of it.
  const first = await attempt(spec, false).catch((error: unknown) => {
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

  if (wait > 0) {
    const waiting = async (): Promise<void> => waitUnlessStopped(context, wait);

    await (context.track?.(waiting) ?? waiting());
  }

  const second = await attempt(
    {
      ...spec,
      label: `${spec.label} (rerun)`,
      prompt: spec.prepareRetry?.() ?? spec.prompt,
      step: rerunStep(spec.step),
    },
    true
  );

  return {...second, isRetried: true};
};
