import {AuditStop, checkoutKeptPark} from './audit-stop.js';
/**
 * Puts the tree back to HEAD after a fix or a call that ended early, its
 * untracked files moved aside (`moveFilesAside`).
 */
import {FixAbandoned} from './fix-abandoned.js';
import type {FixSession} from './fix-session.js';
import {isSecurityRun} from './fix-session.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {git} from './step-helpers.js';
import {listUntrackedPaths, moveFilesAside} from './tree-check.js';

type Reset = {
  /** Whether a published reason may name a file that could not be moved. */
  isFileNamed: boolean;
  step: string;
};

const moveUntracked = (context: FlowContext, reset: Reset): void => {
  const files = listUntrackedPaths(context);

  if (files === undefined) {
    throw checkoutKeptPark('git could not list the untracked files');
  }

  moveFilesAside(context, {...reset, files});
};

/**
 * Resets the tree with its untracked files moved aside. Parks with none
 * deleted when a git command fails or a file cannot be moved.
 */
export const resetTree = (context: FlowContext, reset: Reset): void => {
  // A new file somebody staged is tracked, and the hard reset would delete it.
  if (git(context, 'reset', '-q').exitCode !== 0) {
    throw checkoutKeptPark('git could not unstage the new files');
  }

  // Before the hard reset, which deletes an untracked folder in the way of a
  // tracked file.
  moveUntracked(context, reset);

  // The next fix would commit what a failed reset leaves.
  if (git(context, 'reset', '-q', '--hard', 'HEAD').exitCode !== 0) {
    throw checkoutKeptPark('git could not reset the checkout');
  }

  // A file an undone `.gitignore` edit hid, or one saved since the first list.
  moveUntracked(context, reset);
};

// Why the fix ended, when that may be published: a stop whose findings stand in
// for its reason can describe a security one.
const shownEnding = (error: unknown): string | undefined => {
  if (error instanceof FixAbandoned) {
    return `a fix was abandoned (${error.shownReason})`;
  }

  return (
      error instanceof AuditStop &&
        (error.isReasonShown || error.stopping.length === 0)
    ) ?
      error.message
    : undefined;
};

/**
 * Resets the tree after a fix that `error` ended, and returns what ends it now:
 * `error`, or the park of a stopped reset, its reason opening with why the fix
 * ended when that may be published.
 */
export const resetAfterFix = (session: FixSession, error: unknown): unknown => {
  // A call's undo or a drop already stopped here.
  if (error instanceof AuditStop && error.isCheckoutKept) return error;

  const {context, round} = session;

  try {
    resetTree(context, {
      isFileNamed: !isSecurityRun(session),
      step: `fix-${round}`,
    });
  } catch (error_) {
    logEvent(context, {
      kind: 'reset-refused',
      why: error instanceof Error ? error.message : String(error),
    });

    const ending = shownEnding(error);

    if (error_ instanceof AuditStop && ending !== undefined) {
      error_.message = `${ending}; ${error_.message}`;
    }

    return error_;
  }

  return error;
};
