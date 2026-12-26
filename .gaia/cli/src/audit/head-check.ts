/** The one rule for a HEAD that is not where the run left it: a commit, a reset, an amend or a checkout the audit did not make. */
import {AuditStop} from './audit-stop.js';
import {FixAbandoned} from './fix-abandoned.js';
import type {FlowContext} from './state.js';

type HeadContext = Pick<FlowContext, 'branch' | 'effects' | 'root'>;

/** The commit the run left HEAD at: its last fix's, else the one it started on. */
export const leftHead = (
  fixes: FlowContext['state']['fixes'],
  preAuditHead: string
): string => fixes.at(-1)?.after ?? preAuditHead;

/** Why the run parks when HEAD is no longer at `left` on the audited branch; undefined when it is. */
export const movedHeadReason = (
  {branch, effects, root}: HeadContext,
  left: string
): string | undefined => {
  const read = (...args: string[]): string =>
    effects.run('git', ['-C', root, ...args]).stdout.trim();
  const now = read('rev-parse', 'HEAD');
  const current = read('branch', '--show-current');

  if (now === left && current === branch) return undefined;

  // The branches say what differs when the commits are the same.
  const [from, to] =
    current === branch ?
      ['', '']
    : [` on ${branch}`, current === '' ? ' on no branch' : ` on ${current}`];

  return `HEAD moved during the audit from ${left.slice(0, 9)}${from} to ${now.slice(0, 9) || 'a commit git could not read'}${to}, and the audit did not move it: no review has read what differs, so a person should look before the next audit`;
};

const isMoved = (context: FlowContext): boolean =>
  movedHeadReason(
    context,
    leftHead(context.state.fixes, context.preAuditHead)
  ) !== undefined;

/** Abandons a fix before it commits on a HEAD the run did not leave. */
export const refuseMovedHead = (context: FlowContext): void => {
  if (isMoved(context)) {
    throw new FixAbandoned(
      'HEAD is not where the run left it',
      'HEAD moved while it ran'
    );
  }
};

/**
 * Parks when no fix may build on HEAD, since a fix's commit and push would carry
 * what no review read. The end of the run says where HEAD is (`run-stop.ts`).
 */
export const parkOnMovedHead = (context: FlowContext, reason: string): void => {
  if (isMoved(context)) throw new AuditStop('parked', reason);
};
