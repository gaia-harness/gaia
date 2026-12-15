/** Why the specialist audit ran or was offered, as the audit comment words it. */
import {
  auditLabel,
  isSpecialistAudit,
  listAnd,
  listText,
  plural,
} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import {carriedFindings} from './record-tier-fields.js';
import type {SpecialistAuditSignal} from './signal.js';

// Enough named paths for a human to see what fired; the rest are counted.
const NAMED_SIGNAL_PATHS = 2;

const firedPathsClause = (paths: readonly string[]): string => {
  const named = paths.slice(0, NAMED_SIGNAL_PATHS).map((file) => `\`${file}\``);
  const more = paths.length - named.length;
  const list = (more > 0 ? [...named, `${more} more`] : named).join(', ');

  return paths.length === 1 ?
      `1 changed path is audit machinery or in the signal file (${list})`
    : `${paths.length} changed paths are audit machinery or in the signal file (${list})`;
};

const raisedClause = (signal: SpecialistAuditSignal): string | undefined => {
  const {critical, major, security} = signal.findingCounts;
  const severe = [
    critical > 0 ? `${critical} Critical` : '',
    major > 0 ? `${major} Major` : '',
  ].filter((part) => part !== '');
  const severeCount = critical + major;
  // One subject for both clauses: "the review left ... and raised ...".
  const predicates = [
    severe.length > 0 ?
      `left ${listAnd(severe)} finding${severeCount === 1 ? '' : 's'} unfixed`
    : '',
    security > 0 ?
      `raised ${security} security finding${security === 1 ? '' : 's'}`
    : '',
  ].filter((predicate) => predicate !== '');

  return predicates.length === 0 ?
      undefined
    : `the review ${listAnd(predicates)}`;
};

// The signal's reasons as clauses: the fired paths, worded by `pathsText`,
// then the findings the review raised.
const signalReasons = (
  signal: SpecialistAuditSignal,
  pathsText: (paths: readonly string[]) => string
): string[] => {
  const raised = raisedClause(signal);
  const {firedPaths} = signal;
  const paths =
    firedPaths === undefined ? ['the changed paths could not be read']
    : firedPaths.length > 0 ? [pathsText(firedPaths)]
    : [];

  return [...paths, ...(raised === undefined ? [] : [raised])];
};

const escalationLine = (signal: SpecialistAuditSignal): string => {
  const reasons = signalReasons(
    signal,
    (paths) => `${plural(paths.length, 'signal path')} changed`
  );

  return `Run after the audit, because no one was there to offer it to: ${listAnd(reasons)}.`;
};

const offerLine = (signal: SpecialistAuditSignal): string => {
  const reasons = signalReasons(signal, firedPathsClause);
  const kinds =
    reasons.length === 1 ?
      '1 kind of reason'
    : `${reasons.length} kinds of reason`;

  return `**Specialist audit offered** for ${kinds}: ${reasons.join(', and ')}.`;
};

/**
 * Why the specialist audit ran or was offered: a light route, an unattended
 * escalation (the default flow set the signal), the flag, or the offer.
 */
export const offerLines = (summary: AuditSummary): string[] => {
  const signal = summary.specialistAuditSignal;

  if (summary.route === 'light') {
    return [
      `Light route: ${listText(summary.routeReason)}; challengers, fix reviews and the PR review were skipped.`,
    ];
  }

  if (auditLabel(summary) === 'loop') {
    return ['Asked for with `--loop`, the full review-and-fix loop.'];
  }

  if (isSpecialistAudit(summary)) {
    return [
      signal === undefined ?
        'Asked for with `--specialist`.'
      : escalationLine(signal),
    ];
  }

  // An offer that did not fire needs no one's attention, so it goes unsaid.
  return signal?.isFired ? [offerLine(signal)] : [];
};

/**
 * What a narrow run reviewed: `changes since <sha>` for a delta, `prose only
 * since <sha>` for the prose tier; nothing for a full audit.
 */
export const tierLines = (summary: AuditSummary): string[] => {
  const plan = summary.tier;

  if (plan === undefined || plan.tier === 'full') return [];

  const since = `\`${plan.ancestor.slice(0, 9)}\``;

  // The record's own set, so the line never counts one the next run drops.
  const carried = carriedFindings(summary).length;

  return [
    plan.tier === 'delta' ?
      `Re-audit of the changes since ${since}: an earlier run reviewed the rest.`
    : `Re-audit, prose only since ${since}: every change is Markdown proven prose only, so no code review ran.`,
    ...(carried === 0 ?
      []
    : [
        `${carried} carried from earlier runs, not re-reported, and not counted here.`,
      ]),
  ];
};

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
