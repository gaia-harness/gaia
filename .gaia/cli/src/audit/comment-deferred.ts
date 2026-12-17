/**
 * The full loop's deferred findings in the summary comment: tracked work, so
 * they sit in their own span, outside the accepted residuals span, where the
 * residue tally reads their keys as deferred.
 */
import {
  DEFERRED_END,
  DEFERRED_START,
  leftRowLines,
} from '../residue/leftovers.js';
import {listText, rowLocation} from './comment-format.js';
import {carriedDeferral} from './re-report.js';
import {criterionTag, REASON_TAGS} from './reason-tags.js';
import type {ReasonTag} from './reason-tags.js';
import type {RecordFinding} from './record.js';
import type {Finding} from './state.js';

// A record written before records kept the deferral carries none, so one an
// earlier run deferred and this run re-reported has none; still deferred, so
// only another run settles it. Its row keeps the key either way, or it would
// show nowhere.
const deferralTag = ({deferral}: Finding): ReasonTag =>
  deferral === undefined ?
    REASON_TAGS.anotherRun
  : criterionTag[deferral.criterion];

// A narrow run can carry an earlier run's deferred findings in its record
// without re-reporting them; the row is rebuilt from the record so the comment,
// which the residue tally reads, keeps the debt key.
const carriedRow = (prior: RecordFinding): Finding => ({
  category: 'defect',
  ...carriedDeferral(prior),
  failureScenario: prior.failure_scenario ?? '',
  file: prior.file,
  id: prior.id ?? '',
  isSecurity: false,
  ...(prior.line === undefined ? {} : {line: prior.line}),
  notes: [],
  outcome: 'deferred',
  severity: prior.severity,
  source: 'carried',
  summary: prior.summary,
});

/**
 * The deferred section, with a debt key per row; empty when nothing was
 * deferred. `carried` holds the earlier run's findings a narrow run kept
 * without re-reporting; one `isKept` names is the caller's to list.
 */
export const deferredSection = (
  findings: readonly Finding[],
  carried: readonly RecordFinding[] = [],
  isKept: (finding: Finding) => boolean = () => false
): string[] => {
  const reported = new Set(findings.map(({id}) => id));
  const deferred = [
    ...findings,
    ...carried
      .filter(
        (prior) =>
          prior.outcome === 'deferred' &&
          (prior.id === undefined || !reported.has(prior.id))
      )
      .map(carriedRow),
  ].filter(
    (finding) =>
      !finding.isSecurity && finding.outcome === 'deferred' && !isKept(finding)
  );

  if (deferred.length === 0) return [];

  return [
    DEFERRED_START,
    ...deferred.flatMap((finding) =>
      leftRowLines({
        impact: finding.failureScenario,
        key: `class=audit-deferred path=${listText(finding.file) || '-'} line=${finding.line ?? 0}`,
        location: rowLocation(finding),
        severity: finding.severity,
        summary: finding.summary,
        tag: deferralTag(finding),
      })
    ),
    DEFERRED_END,
  ];
};

/** A deferred finding line's criterion field, in any flow; empty when none is known. */
export const deferralField = ({deferral, outcome}: Finding): string =>
  outcome === 'deferred' && deferral !== undefined ?
    ` deferred=${deferral.criterion}`
  : '';

/** The loop's extra field on a finding line: authorship. */
export const loopFindingFields = (finding: Finding): string =>
  ` authored=${finding.isAuthored === true ? 'yes' : 'no'}`;
