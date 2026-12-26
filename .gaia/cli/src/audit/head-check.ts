/** The one rule for a HEAD that is not where the run left it: a commit, a reset, an amend or a checkout the audit did not make. */
import {AuditStop} from './audit-stop.js';
import {FixAbandoned} from './fix-abandoned.js';
import type {FlowContext} from './state.js';
import {git} from './step-helpers.js';

type HeadContext = Pick<FlowContext, 'branch' | 'effects' | 'root'>;

/** The commit the run left HEAD at: its last fix's, else the one it started on. */
export const leftHead = (
  fixes: FlowContext['state']['fixes'],
  preAuditHead: string
): string => fixes.at(-1)?.after ?? preAuditHead;

/** Why the run parks when HEAD is no longer at `left` on the audited branch; undefined when it is. */
export const movedHeadReason = (
  context: HeadContext,
  left: string
): string | undefined => {
  const now = git(context, 'rev-parse', 'HEAD').stdout.trim();
  const isSameBranch =
    git(context, 'branch', '--show-current').stdout.trim() === context.branch;

  if (now === left && isSameBranch) return undefined;

  // Published, so it names no other branch: that one may be unpushed.
  return `HEAD moved during the audit from ${left.slice(0, 9)} to ${now.slice(0, 9) || 'a commit git could not read'}${isSameBranch ? '' : ', off the audited branch'}, and the audit did not move it: no review is sure to have read what differs, so a person should look before the next audit`;
};

/** Whether HEAD is no longer where the run left it. */
export const isHeadMoved = (
  context: HeadContext & Pick<FlowContext, 'preAuditHead' | 'state'>
): boolean =>
  movedHeadReason(
    context,
    leftHead(context.state.fixes, context.preAuditHead)
  ) !== undefined;

/** Abandons a fix before it commits on a HEAD the run did not leave. */
export const refuseMovedHead = (context: FlowContext): void => {
  if (isHeadMoved(context)) {
    throw new FixAbandoned(
      'HEAD is not where the run left it',
      'HEAD moved while it ran'
    );
  }
};

/**
 * Parks when no fix may build on HEAD, since a fix's commit and push would carry
 * what no review is sure to have read. The end of the run says where HEAD is
 * (`run-stop.ts`).
 */
export const parkOnMovedHead = (context: FlowContext, reason: string): void => {
  if (isHeadMoved(context)) throw new AuditStop('parked', reason);
};
