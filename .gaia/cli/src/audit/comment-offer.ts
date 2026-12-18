/** The hidden run line's specialist-offer fields. */
import {auditLabel, isSpecialistAudit} from './comment-format.js';
import type {AuditSummary} from './comment.js';

/** The run line's `offered=` and `reasons=` fields. */
export const offeredFields = (summary: AuditSummary): string => {
  const signal = summary.specialistAuditSignal;

  if (auditLabel(summary) === 'loop') return 'offered=no reasons=loop';

  if (signal === undefined) {
    return isSpecialistAudit(summary) ?
        'offered=asked reasons=flag'
      : 'offered=no reasons=none';
  }

  const {critical, major, security} = signal.findingCounts;
  const reasons = [
    ...(signal.firedPaths === undefined ? ['paths:unreadable'] : []),
    ...(signal.firedPaths !== undefined && signal.firedPaths.length > 0 ?
      [`paths:${signal.firedPaths.length}`]
    : []),
    ...(critical > 0 ? [`critical:${critical}`] : []),
    ...(major > 0 ? [`major:${major}`] : []),
    ...(security > 0 ? [`security:${security}`] : []),
  ];

  return `offered=${signal.isFired ? 'yes' : 'no'} reasons=${reasons.join(',') || 'none'}`;
};
