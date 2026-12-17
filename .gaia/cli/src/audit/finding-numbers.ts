/** How a review's new findings are numbered. */
import type {AuditState} from './state.js';

/**
 * The highest number an id of `source` (`<source>#<n>`) has in this run, in
 * the findings a narrow plan carries or in the park an accepted park's rerun
 * follows; 0 when none has one. A new finding is numbered past it, so it never
 * takes the id of an earlier one.
 */
export const lastFindingNumber = (
  {
    findings,
    parkedIds = [],
    tier: plan,
  }: Pick<AuditState, 'findings' | 'parkedIds' | 'tier'>,
  source: string
): number =>
  Math.max(
    0,
    ...[
      ...findings.map((finding) => finding.id),
      ...parkedIds,
      ...(plan === undefined || plan.tier === 'full' ?
        []
      : plan.priorFindings.map((finding) => finding.id ?? '')),
    ]
      .filter((id) => id.startsWith(`${source}#`))
      .map((id) => Number(id.slice(source.length + 1)) || 0)
  );
