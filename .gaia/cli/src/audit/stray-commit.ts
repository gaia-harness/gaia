/** A commit on the audited branch that the run did not record, such as one by a fixer stopped halfway. */
import {FixAbandoned} from './fix-abandoned.js';
import {AuditStop} from './model.js';
import type {FixRecord, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {gitText} from './step-helpers.js';

type Recorded = Pick<FixRecord, 'after'>;

const headOf = (context: FlowContext): string =>
  gitText(context, 'rev-parse', 'HEAD');

/** Abandons a fix when a call committed by itself; `strayCommitStop` then parks the run. */
export const refuseStrayCommit = (
  context: FlowContext,
  {after}: Recorded
): void => {
  if (headOf(context) !== after) {
    throw new FixAbandoned(
      'HEAD holds a commit the audit did not record',
      'one of its calls made a commit'
    );
  }
};

/**
 * The stop for a fix that `error` ended with HEAD not where `record` left it;
 * undefined when it is there, or for a driver error. The next fix would commit
 * on top of such a commit and push both, and its review reads only its own
 * range. The commit stays: it may hold work to keep. Once it is on the pull
 * request, the next audit reviews it. A park pushes it, unless the autonomy
 * sweep holds it; an interrupted run does not. Not an `unfinishedPark`, whose
 * comment can say that nothing blocks the merge.
 */
export const strayCommitStop = (
  context: FlowContext,
  {after}: Recorded,
  error: unknown
): AuditStop | undefined => {
  const isStop = error instanceof AuditStop;

  if (!isStop && !(error instanceof FixAbandoned)) return undefined;

  const head = headOf(context);

  if (head === after) return undefined;

  logEvent(context, {
    expected: after,
    head,
    kind: 'stray-commit',
    why: error.message,
  });

  const reason = `the branch has a commit the audit did not record (${head.slice(0, 9)}), so no review read it: keep, revert or drop it, push the branch, then run the audit again`;

  return isStop ?
      Object.assign(
        new AuditStop(
          error.verdict,
          `${error.message}; ${reason}`,
          error.stopping
        ),
        {isReasonShown: error.isReasonShown}
      )
    : new AuditStop(
        'parked',
        `a fix was abandoned (${error.shownReason}); ${reason}`
      );
};
