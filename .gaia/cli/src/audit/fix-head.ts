/**
 * Reads of the tree at HEAD for the scope budget, which must not take a failed
 * read for a missing file: that would park a fix as past its budget and ask a
 * person to accept a git failure.
 */
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {FixAbandoned} from './fix-abandoned.js';
import type {FlowContext} from './state.js';
import {git, showAt} from './step-helpers.js';

const unread = (): FixAbandoned => {
  const reason = 'git could not read the tree the fix started from';

  return new FixAbandoned(`fix budget: ${reason}`, reason);
};

/** The files at HEAD, all of them or those under `paths`. */
export const listHead = (
  context: FlowContext,
  paths: readonly string[] = []
): string[] => {
  const listed = git(
    context,
    ...gitZArgs('ls-tree', ['-r', '--name-only', 'HEAD', '--', ...paths])
  );

  if (listed.exitCode !== 0) throw unread();

  return splitZStream(listed.stdout);
};

/** A file's text at HEAD; undefined when HEAD does not hold it. */
export const readHead = (
  context: FlowContext,
  file: string
): string | undefined => {
  const text = showAt(context, 'HEAD', file);

  if (text === undefined && listHead(context, [file]).includes(file)) {
    throw unread();
  }

  return text;
};
