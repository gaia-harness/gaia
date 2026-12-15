/**
 * The full loop's deferred findings in the summary comment: tracked work, so
 * they sit under their own heading in their own span, outside the accepted
 * residuals span, where the residue tally reads their keys.
 */
import {CANON_DEFER} from '../residue/attribution.js';
import {DEFERRED_END, DEFERRED_START} from '../residue/leftovers.js';
import {findingRow} from './comment-attention.js';
import {listText} from './comment-format.js';
import {deferralCriterionText} from './minor-rubric.js';
import {carriedDeferral} from './re-report.js';
import type {RecordFinding} from './record.js';
import type {Finding} from './state.js';

// A record written before records kept the deferral carries none, so one an
// earlier run deferred and this run re-reported has none; without a row it would show
// nowhere.
const deferralText = ({deferral}: Finding): string =>
  deferral === undefined ?
    'deferred in an earlier run'
  : `criterion ${deferral.criterion}, by the ${deferral.by}: ${deferralCriterionText[deferral.criterion]}`;

// A narrow run can carry an earlier run's deferred findings in its record
// without re-reporting them (which ones: `carriedFindings` in
// `record-tier-fields.ts`, not the private one in `re-report.ts`); the row is rebuilt
// from the record so the comment, which the residue tally reads, keeps the debt key.
const carriedRow = (prior: RecordFinding): Finding => ({
  category: 'defect',
  ...carriedDeferral(prior),
  failureScenario: '',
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
 * without re-reporting.
 */
export const deferredSection = (
  findings: readonly Finding[],
  carried: readonly RecordFinding[] = []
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
  ].filter((finding) => !finding.isSecurity && finding.outcome === 'deferred');

  if (deferred.length === 0) return [];

  return [
    DEFERRED_START,
    CANON_DEFER,
    '',
    ...deferred.flatMap((finding) => {
      const key = `class=audit-deferred path=${listText(finding.file) || '-'} line=${finding.line ?? 0}`;

      return findingRow(
        finding,
        ` (${deferralText(finding)}) <!-- gaia-debt-key: v1 ${key} -->`,
        false
      );
    }),
    DEFERRED_END,
    '',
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
