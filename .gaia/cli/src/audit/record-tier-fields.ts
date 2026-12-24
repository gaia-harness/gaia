/** The record fields the next run plans its tier from. */
import type {AuditSummary} from './comment.js';
import type {AuditRecord} from './record.js';
import {recheckFindings} from './review-scope.js';
import {holdsSecurity} from './run-security.js';
import {PR_BODY_FILE} from './state.js';

/** The earlier runs' findings this run neither checked nor re-reported. */
export const uncheckedPriors = (
  published: AuditSummary
): AuditRecord['findings'] & object => {
  const plan = published.tier;
  const narrow = plan === undefined || plan.tier === 'full' ? undefined : plan;
  // The prose tier runs no code review, so what the seed left still stands. A
  // delta's code review is not handed PR-body findings, so without a PR review
  // of its own they still stand too. One a review re-reported is this run's own
  // finding now.
  const unreported = (narrow?.priorFindings ?? []).filter(
    ({id}) => !published.findings.some((finding) => finding.id === id)
  );

  if (narrow === undefined) return [];
  if (narrow.tier === 'prose') return unreported;
  if (published.hasPrReviewRun === true) return [];

  return unreported.filter((finding) => finding.file === PR_BODY_FILE);
};

/**
 * The `uncheckedPriors` this run's record carries forward. A run that raised a
 * security finding carries none: they were never checked against it, and the
 * next run is full.
 */
export const carriedFindings = (
  published: AuditSummary
): AuditRecord['findings'] & object =>
  holdsSecurity(published.findings) ? [] : uncheckedPriors(published);

/**
 * This run's tier and ancestor, whether its first review finished and the
 * head it read, the non-security findings for the next run to re-check, and
 * the head the chain's last PR review read, and how many deferred findings it
 * withholds as security. A run that raised a security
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
  | 'withheld_deferred'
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
  const withheldDeferred =
    (published.withheldDeferred ?? 0) +
    published.findings.filter(
      (finding) => finding.isSecurity && finding.outcome === 'deferred'
    ).length;

  return {
    ...(narrow === undefined ? {} : {ancestor: narrow.ancestor}),
    findings: [
      ...carriedFindings(published),
      ...recheckFindings(published.findings),
    ],
    pr_reviewed: prReviewedHead !== undefined,
    ...(prReviewedHead === undefined ? {} : {pr_reviewed_head: prReviewedHead}),
    reviewed: reviewedHead !== undefined,
    ...(reviewedHead === undefined ? {} : {reviewed_head: reviewedHead}),
    tier: plan.tier,
    ...(withheldDeferred === 0 ? {} : {withheld_deferred: withheldDeferred}),
  };
};
