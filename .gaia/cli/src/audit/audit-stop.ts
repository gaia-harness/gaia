/** What a step throws to stop the audit, and the kinds of park. */
import type {Finding} from './state.js';

/**
 * Thrown to stop the audit: `parked` with a park reason, or `interrupted` by
 * a rate limit, a signal to the driver or a CI wait that stopped with an exit
 * code the driver does not know. A park that stopped on findings names them,
 * so a person can accept each as by design. `isUnfinishedOnly`
 * marks a park whose reason does not itself block the merge; on any other the
 * summary comment never says nothing does. `isReasonShown` marks one whose
 * reason the comment gives beside its findings.
 */
export class AuditStop extends Error {
  /** Whether the checkout stays as it is, since it may still hold a file to save. */
  readonly isCheckoutKept: boolean = false;

  readonly isReasonShown: boolean = false;

  /** Whether the call it stopped only left untracked files, now out of the tree, so that call can be tried again (`callWithRetry`). */
  readonly isStrayFilesOnly: boolean = false;

  readonly isUnfinishedOnly: boolean = false;

  constructor(
    readonly verdict: 'interrupted' | 'parked',
    message: string,
    readonly stopping: readonly Finding[] = []
  ) {
    super(message);
  }
}

/** A park on no finding, for a reason that kept the audit from finishing and does not itself block the merge. */
export const unfinishedPark = (reason: string): AuditStop =>
  Object.assign(new AuditStop('parked', reason), {isUnfinishedOnly: true});

/** A park that leaves the checkout for a person to save what `problem` kept there. */
export const checkoutKeptPark = (problem: string): AuditStop =>
  Object.assign(
    new AuditStop(
      'parked',
      `${problem}, so the audit stopped: save what you need from the checkout, discard the rest, then run the audit again`
    ),
    {isCheckoutKept: true, isReasonShown: true}
  );

/** A park on findings whose reason says what their rows cannot. It is published, so it never describes a security finding. */
export const explainedPark = (
  reason: string,
  stopping: readonly Finding[]
): AuditStop =>
  Object.assign(new AuditStop('parked', reason, stopping), {
    isReasonShown: true,
  });
