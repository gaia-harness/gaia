/** Calls that run at the same time: what each one's failure means for the rest. */
import {AuditStop} from './audit-stop.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';

const messageOf = (reason: unknown): string =>
  reason instanceof Error ? reason.message : String(reason);

type Fulfilled<Results extends Settled> = {
  -readonly [Key in keyof Results]: Results[Key] extends (
    PromiseSettledResult<infer Value>
  ) ?
    Value
  : never;
};

type Settled = readonly PromiseSettledResult<unknown>[];

/**
 * What every call answered, in the order given, or a throw of the failure the
 * run stops on when any failed: an interruption (a rate limit, a stop) before
 * any other, since a rerun may clear it, else the first in the order given. The
 * others are logged. Call it only after every result that did arrive is
 * recorded.
 */
export const fulfilledOrThrow = <const Results extends Settled>(
  context: Pick<FlowContext, 'auditFolder' | 'effects'>,
  settled: Results
): Fulfilled<Results> => {
  const failures = settled.flatMap((result) =>
    result.status === 'rejected' ? [result.reason as unknown] : []
  );

  if (failures.length === 0) {
    return settled.map((result) =>
      result.status === 'fulfilled' ? result.value : undefined
    ) as Fulfilled<Results>;
  }

  const thrown =
    failures.find(
      (failure) =>
        failure instanceof AuditStop && failure.verdict === 'interrupted'
    ) ?? failures[0];

  for (const failure of failures) {
    if (failure !== thrown) {
      logEvent(context, {
        kind: 'side-by-side-failure',
        reason: messageOf(failure),
      });
    }
  }

  throw thrown;
};
