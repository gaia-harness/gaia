/**
 * Puts the tree back to HEAD after a fix or a call that ended early. A person
 * may have saved a file there meanwhile, so what git does not track is moved
 * into the run's audit folder, never deleted.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import {AuditStop} from './model.js';
import {holdsSecurity} from './run-security.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {git} from './step-helpers.js';
import {listUntrackedPaths, moveFilesAside} from './tree-check.js';

type Reset = {
  /** Where the untracked files go; no other reset may use it. */
  folder: string;
  /** Whether a published reason may name a file that could not be moved. */
  isFileNamed: boolean;
  /** Whether a published reason may name `folder`. */
  isFolderNamed: boolean;
};

/** A stop that leaves the checkout as it is, since it may still hold a file to save. */
class ResetRefused extends AuditStop {}

const folderText = (context: FlowContext, folder: string): string =>
  `in ${path.relative(context.auditFolder, folder)} in the run's audit folder`;

const notReset = (
  context: FlowContext,
  {folder, isFolderNamed}: Reset,
  {isAnyMoved, problem}: {isAnyMoved: boolean; problem: string}
): ResetRefused => {
  const where =
    isFolderNamed ?
      folderText(context, folder)
    : "in the run's audit folder, where `events.jsonl` lists them";
  const moved =
    isAnyMoved ? `; the untracked files already moved are ${where}` : '';

  return Object.assign(
    new ResetRefused(
      'parked',
      `${problem}, so the audit stopped: save what you need from the checkout, discard the rest, then run the audit again${moved}`
    ),
    {isReasonShown: true}
  );
};

/**
 * Moves `listed`, untracked files, into `to` and logs where they went. Returns
 * whether it moved any. Parks when one cannot be moved.
 */
export const moveOutOfCheckout = (
  context: FlowContext,
  reset: Reset,
  {
    isAnyMoved = false,
    listed,
    to = reset.folder,
  }: {isAnyMoved?: boolean; listed: readonly string[]; to?: string}
): boolean => {
  // git lists a nested repository as a directory; one stays where it is.
  const files = listed.filter((file) => !file.endsWith('/'));

  if (files.length === 0) return false;

  const unmoved = moveFilesAside(context, {files, folder: to});
  const moved =
    unmoved === undefined ? files : files.slice(0, files.indexOf(unmoved));

  logEvent(context, {
    files: moved,
    folder: to,
    kind: 'left-files',
    ...(unmoved !== undefined && {
      stillInCheckout: files.slice(moved.length),
      unmoved,
    }),
  });

  if (unmoved !== undefined) {
    throw notReset(context, reset, {
      isAnyMoved: isAnyMoved || moved.length > 0,
      problem: `${reset.isFileNamed ? unmoved : 'an untracked file (recorded locally)'} could not be moved out of the checkout`,
    });
  }

  return true;
};

// Whether it moved any. Parks when git cannot list them or one cannot be moved.
const moveUntracked = (
  context: FlowContext,
  reset: Reset,
  {isAnyMoved, to}: {isAnyMoved: boolean; to: string}
): boolean => {
  const listed = listUntrackedPaths(context);

  if (listed === undefined) {
    throw notReset(context, reset, {
      isAnyMoved,
      problem: 'git could not list the untracked files',
    });
  }

  return moveOutOfCheckout(context, reset, {isAnyMoved, listed, to});
};

/**
 * Resets the tree with its untracked files moved aside. Returns whether it
 * moved any. Parks with no untracked file deleted when a git command fails
 * or a file cannot be moved.
 */
export const resetTree = (context: FlowContext, reset: Reset): boolean => {
  // A new file somebody staged is tracked, and the hard reset would delete it.
  if (git(context, 'reset', '-q').exitCode !== 0) {
    throw notReset(context, reset, {
      isAnyMoved: false,
      problem: 'git could not unstage the new files',
    });
  }

  const isMoved = moveUntracked(context, reset, {
    isAnyMoved: false,
    to: reset.folder,
  });

  // The next fix would commit what a failed reset leaves.
  if (git(context, 'reset', '-q', '--hard', 'HEAD').exitCode !== 0) {
    throw notReset(context, reset, {
      isAnyMoved: isMoved,
      problem: 'git could not reset the checkout',
    });
  }

  // A file an undone `.gitignore` edit hid, or one saved since the first list.
  // Its own folder keeps it from replacing a copy moved before.
  const isMovedLater = moveUntracked(context, reset, {
    isAnyMoved: isMoved,
    to: path.join(reset.folder, 'after-reset'),
  });

  return isMoved || isMovedLater;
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
 * `error`, its reason naming the folder of any files moved, or the park of a
 * stopped reset, its reason opening with why the fix ended when that may be
 * published.
 */
export const resetAfterFix = (
  context: FlowContext,
  error: unknown,
  {folder, isSecurityWork}: {folder: string; isSecurityWork: boolean}
): unknown => {
  // A call's undo or a drop already stopped here: the checkout may hold a file to save.
  if (error instanceof ResetRefused) return error;

  let isMoved: boolean;

  try {
    isMoved = resetTree(context, {
      folder,
      isFileNamed: !isSecurityWork && !holdsSecurity(context.state.findings),
      isFolderNamed: true,
    });
  } catch (error_) {
    logEvent(context, {
      kind: 'reset-refused',
      why: error instanceof Error ? error.message : String(error),
    });

    const ending = shownEnding(error);

    if (error_ instanceof ResetRefused && ending !== undefined) {
      error_.message = `${ending}; ${error_.message}`;
    }

    return error_;
  }

  if (!isMoved) return error;

  const note = `; the untracked files it left are ${folderText(context, folder)}`;

  if (error instanceof FixAbandoned) error.shownReason += note;
  else if (error instanceof AuditStop) error.message += note;

  return error;
};
