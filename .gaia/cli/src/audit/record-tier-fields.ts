/** The record fields the next run plans its tier from. */
import type {AuditSummary} from './comment.js';
import type {AuditRecord} from './record.js';
import {
  fixReviewFindings,
  isCarried,
  standingFindings,
} from './review-scope.js';
import {isUnfixedSecurity} from './security-record.js';
import type {RecordVerdict} from './state.js';

// A run whose own PR review did not run keeps the head the chain's last one
// read, so the next PR review does not skip what that one never saw. A record
// that kept no head stands in with the ancestor this run planned from, never
// with this run's own head.
const prReviewedHeadOf = ({
  isPrReviewed,
  prReviewedHead,
  tier,
}: AuditSummary): string | undefined => {
  if (isPrReviewed === true) return prReviewedHead;

  return tier !== undefined && tier.tier !== 'full' && tier.isPrReviewed ?
      (tier.prReviewedHead ?? tier.ancestor)
    : undefined;
};

/**
 * What the next run plans its tier from: this run's tier and ancestor, the
 * findings left standing, whether a security finding forces a full audit, whether
 * this head was reviewed, and whether a PR review covers the pull request up
 * to it.
 */
export const tierFields = (
  published: AuditSummary,
  verdict: RecordVerdict
): Pick<
  AuditRecord,
  | 'ancestor'
  | 'findings'
  | 'fix_unreviewed'
  | 'pr_reviewed'
  | 'pr_reviewed_head'
  | 'reviewed'
  | 'reviewed_head'
  | 'security_park'
  | 'tier'
> => {
  const plan = published.tier;
  const isNarrow = plan !== undefined && plan.tier !== 'full';
  const isFixUnread = published.isFixUnreviewed === true;
  // A run that ran every stage, or parked, may leave fix commits no review
  // read; the next delta then starts at the head the last review did read.
  const unreadSince =
    isFixUnread && (published.isEveryStageRun || verdict === 'parked') ?
      published.reviewedHead
    : undefined;
  const isReviewed =
    published.isReviewed === true &&
    (!isFixUnread || unreadSince !== undefined);

  const prReviewedHead = prReviewedHeadOf(published);

  return {
    ...(isNarrow ? {ancestor: plan.ancestor} : {}),
    // No review runs in the prose tier, so what the ancestor left still stands.
    findings: [
      ...(plan?.tier === 'prose' ? plan.priorFindings : []),
      // A fix no review read leaves `fixed` a claim, so the next delta
      // re-checks those too.
      ...(unreadSince === undefined ?
        standingFindings(published.findings)
      : fixReviewFindings(
          published.findings.filter((finding) => isCarried(finding))
        )),
    ],
    pr_reviewed:
      published.isPrReviewed === true || (isNarrow && plan.isPrReviewed),
    ...(prReviewedHead === undefined ? {} : {pr_reviewed_head: prReviewedHead}),
    reviewed: isReviewed,
    ...(isReviewed && unreadSince !== undefined ?
      {reviewed_head: unreadSince}
    : {}),
    ...(published.isReviewed === true && !isReviewed ?
      {fix_unreviewed: true}
    : {}),
    // No security finding is carried forward, so one whose fix no review read
    // counts as unfixed whatever the verdict: only a full audit sees it again.
    // A fix an earlier review confirmed is not in `unreadFixIds`.
    security_park: published.findings.some(
      (finding) =>
        (verdict === 'parked' && isUnfixedSecurity(finding)) ||
        (finding.isSecurity &&
          published.unreadFixIds?.includes(finding.id) === true)
    ),
    tier: plan?.tier ?? 'full',
  };
};
