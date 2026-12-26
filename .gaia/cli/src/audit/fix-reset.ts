/**
 * Puts the tree back to HEAD after a fix or a call that ended early. A person
 * may have saved a file there meanwhile, so what git does not track is moved
 * into the run's audit folder, never deleted.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import {AuditStop} from './model.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {git} from './step-helpers.js';
import {listUntrackedPaths, moveFilesAside} from './tree-check.js';

/** A reset stopped because the checkout may still hold a file it would lose. */
class ResetRefused extends AuditStop {}

// Published, so a file's name stays out of it while a security finding exists.
const notReset = (context: FlowContext, file?: string): ResetRefused => {
  const isNamed =
    file !== undefined &&
    !context.state.findings.some((finding) => finding.isSecurity);
  const problem =
    file === undefined ?
      'git could not unstage or list the new files'
    : `${isNamed ? file : 'an untracked file (recorded locally)'} could not be moved out of the checkout`;

  return new ResetRefused(
    'parked',
    `${problem}, so the audit stopped: save what you need from the checkout, discard the rest, then run the audit again`
  );
};

// Whether it moved any. Parks when git cannot list them or one cannot be moved.
const moveUntracked = (context: FlowContext, folder: string): boolean => {
  const listed = listUntrackedPaths(context);

  if (listed === undefined) throw notReset(context);

  // git lists a nested repository as a directory; one stays where it is.
  const files = listed.filter((file) => !file.endsWith('/'));

  if (files.length === 0) return false;

  const unmoved = moveFilesAside(context, {files, folder});

  logEvent(context, {
    files,
    folder,
    kind: 'left-files',
    ...(unmoved !== undefined && {unmoved}),
  });

  if (unmoved !== undefined) throw notReset(context, unmoved);

  return true;
};

/**
 * Resets the tree with its untracked files moved into `folder`, which no other
 * reset may use. Returns the folder's path in the run's audit folder when it
 * moved any. Parks with no untracked file deleted when git cannot unstage or
 * list them or one cannot be moved.
 */
export const resetTree = (
  context: FlowContext,
  folder: string
): string | undefined => {
  // A new file somebody staged is tracked, and the hard reset would delete it.
  if (git(context, 'reset', '-q').exitCode !== 0) throw notReset(context);

  const isMoved = moveUntracked(context, folder);

  git(context, 'reset', '-q', '--hard', 'HEAD');

  // A file an undone `.gitignore` edit hid, or one saved since the first list.
  // Its own folder keeps it from replacing a copy moved before.
  const isMovedLater = moveUntracked(context, path.join(folder, 'after-reset'));

  return isMoved || isMovedLater ?
      path.relative(context.auditFolder, folder)
    : undefined;
};

/**
 * Resets the tree after a fix that `error` ended, and returns what ends it now:
 * `error`, its reason naming the folder of any files moved, or the park of a
 * stopped reset.
 */
export const resetAfterFix = (
  context: FlowContext,
  error: unknown,
  folder: string
): unknown => {
  // A call's undo already stopped here: the checkout may hold a file to save.
  if (error instanceof ResetRefused) return error;

  let moved: string | undefined;

  try {
    moved = resetTree(context, folder);
  } catch (error_) {
    logEvent(context, {
      kind: 'reset-refused',
      why: error instanceof Error ? error.message : String(error),
    });

    return error_;
  }

  if (moved === undefined) return error;

  const note = `; the untracked files it left are in ${moved} in the run's audit folder`;

  if (error instanceof FixAbandoned) error.shownReason += note;
  else if (error instanceof AuditStop) error.message += note;

  return error;
};
