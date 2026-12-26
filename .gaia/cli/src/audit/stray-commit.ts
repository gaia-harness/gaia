/** A move of the audited branch that the run did not record, such as a commit by a fixer stopped halfway. */
import {FixAbandoned} from './fix-abandoned.js';
import {AuditStop} from './model.js';
import type {FixRecord, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {git, gitText} from './step-helpers.js';

type Recorded = Pick<FixRecord, 'after'>;

const headOf = (context: FlowContext): string =>
  gitText(context, 'rev-parse', 'HEAD');

// Whether every commit of `older` is in `newer`.
const holds = (context: FlowContext, newer: string, older: string): boolean =>
  git(context, 'merge-base', '--is-ancestor', older, newer).exitCode === 0;

/** Abandons a fix when a call moved the branch by itself; `strayCommitStop` then parks the run. */
export const refuseStrayCommit = (
  context: FlowContext,
  {after}: Recorded
): void => {
  const head = headOf(context);

  if (head !== after) {
    throw new FixAbandoned(
      `HEAD is at ${head}, not at ${after}`,
      holds(context, after, head) ?
        'one of its calls moved the branch back'
      : 'one of its calls made a commit'
    );
  }
};

/**
 * The stop for a fix that `error` ended with HEAD not where `record` left it;
 * undefined when it is there, or for a driver error. The next fix would commit
 * on top of such a commit and push both, and its review reads only its own
 * range. The commit stays: it may hold work to keep. Once it is on the pull
 * request, the next audit reviews it. A park pushes it, unless the autonomy
 * sweep holds it; an interrupted run does not. A branch moved back stays there
 * too, and the reason names the commit it left. Not an `unfinishedPark`, whose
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

  const reason =
    holds(context, after, head) ?
      `a call of the fix moved the branch back from ${after.slice(0, 9)} to ${head.slice(0, 9)}, a commit it already held: restore it with \`git reset --keep ${after.slice(0, 9)}\`, then run the audit again`
    : `the branch has a commit the audit did not record (${head.slice(0, 9)}), so no review read it: keep, revert or drop it, push the branch, then run the audit again`;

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
