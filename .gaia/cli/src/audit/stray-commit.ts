/** A commit on the audited branch that the run did not make, such as one by a fixer stopped halfway. */
import type {AuditStop} from './model.js';
import {unfinishedPark} from './model.js';
import type {FixRecord, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {gitText} from './step-helpers.js';

/**
 * The park for a HEAD that is not where `record` left it; undefined when it is.
 * The next fix would commit on top of such a commit and push both, and its
 * review reads only its own range. The commit stays: it may hold work to keep.
 */
export const strayCommitPark = (
  context: FlowContext,
  {after}: Pick<FixRecord, 'after'>
): AuditStop | undefined => {
  const head = gitText(context, 'rev-parse', 'HEAD');

  if (head === after) return undefined;

  logEvent(context, {expected: after, head, kind: 'stray-commit'});

  return unfinishedPark(
    `the branch has a commit the audit did not record (${head.slice(0, 9)}), so no review read it: check it, then drop it or push it, and run the audit again`
  );
};
