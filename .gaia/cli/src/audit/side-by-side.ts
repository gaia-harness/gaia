/** Calls that run at the same time: what each one's failure means for the rest. */
import {AuditStop} from './model.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';

const messageOf = (reason: unknown): string =>
  reason instanceof Error ? reason.message : String(reason);

/**
 * Throws the failure the run stops on, when any call failed: an interruption
 * (a rate limit, a stop) before any other, since a rerun may clear it, else the
 * first in the order given. The others are logged. Call it only after every
 * result that did arrive is recorded.
 */
export const throwFailure = (
  context: Pick<FlowContext, 'auditFolder' | 'effects'>,
  settled: readonly PromiseSettledResult<unknown>[]
): void => {
  const failures = settled.flatMap((result) =>
    result.status === 'rejected' ? [result.reason as unknown] : []
  );

  if (failures.length === 0) return;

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
