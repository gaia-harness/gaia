/** The record fields the next run plans its tier from. */
import type {AuditSummary} from './comment.js';
import type {AuditRecord} from './record.js';
import {recheckFindings} from './review-scope.js';
import {holdsSecurity} from './run-security.js';

/**
 * This run's tier and ancestor, whether its first review finished and the
 * head it read, the non-security findings for the next run to re-check, and
 * the head the chain's last PR review read. A run that raised a security
 * finding is never reviewed for a later run's purposes: the next run audits
 * in full.
 */
export const tierFields = (
  published: AuditSummary
): Pick<
  AuditRecord,
  | 'ancestor'
  | 'findings'
  | 'pr_reviewed'
  | 'pr_reviewed_head'
  | 'reviewed'
  | 'reviewed_head'
  | 'tier'
> => {
  const plan = published.tier ?? {reason: '', tier: 'full'};
  const narrow = plan.tier === 'full' ? undefined : plan;
  const reviewedHead =
    published.findings.some((finding) => finding.isSecurity) ?
      undefined
    : published.reviewedHead;
  // A narrow run's chain keeps the earlier PR review's head when its own did
  // not run.
  const prReviewedHead = published.prReviewedHead ?? narrow?.prReviewedHead;

  return {
    ...(narrow === undefined ? {} : {ancestor: narrow.ancestor}),
    findings: [
      // The prose tier runs no code review, so what the seed left still stands,
      // unless this run raised a security finding: the seed's findings were
      // never checked against it, and the next run is full anyway.
      ...(narrow?.tier === 'prose' && !holdsSecurity(published.findings) ?
        narrow.priorFindings
      : []),
      ...recheckFindings(published.findings),
    ],
    pr_reviewed: prReviewedHead !== undefined,
    ...(prReviewedHead === undefined ? {} : {pr_reviewed_head: prReviewedHead}),
    reviewed: reviewedHead !== undefined,
    ...(reviewedHead === undefined ? {} : {reviewed_head: reviewedHead}),
    tier: plan.tier,
  };
};
