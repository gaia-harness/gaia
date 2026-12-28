/** How a review's new findings are numbered. */
import type {RecordFinding} from './record.js';
import type {AuditState} from './state.js';

/**
 * The findings the narrow plan carries from the earlier run; a full one carries
 * only the breaks of an audit's own fix.
 */
export const carriedFindings = ({
  carriedBreaks = [],
  tier: plan,
}: Pick<AuditState, 'carriedBreaks' | 'tier'>): readonly RecordFinding[] =>
  plan === undefined || plan.tier === 'full' ?
    carriedBreaks
  : plan.priorFindings;

/**
 * The highest number an id of `source` (`<source>#<n>`) has in this run, in
 * the findings a narrow plan carries or in `parkedIds`; 0 when none has one. A
 * new finding is numbered past it, so it never takes the id of an earlier one.
 */
export const lastFindingNumber = (
  state: Pick<AuditState, 'carriedBreaks' | 'findings' | 'parkedIds' | 'tier'>,
  source: string
): number =>
  Math.max(
    0,
    ...[
      ...state.findings.map((finding) => finding.id),
      ...(state.parkedIds ?? []),
      ...carriedFindings(state).map((finding) => finding.id ?? ''),
    ]
      .filter((id) => id.startsWith(`${source}#`))
      .map((id) => Number(id.slice(source.length + 1)) || 0)
  );
