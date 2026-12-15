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
import type {Finding} from './state.js';

// A record written before records kept the deferral carries none, so one an
// earlier run deferred and this run re-reported has none; without a row it would show
// nowhere.
const deferralText = ({deferral}: Finding): string =>
  deferral === undefined ?
    'deferred in an earlier run'
  : `criterion ${deferral.criterion}, by the ${deferral.by}: ${deferralCriterionText[deferral.criterion]}`;

/** The deferred section, with a debt key per row; empty when nothing was deferred. */
export const deferredSection = (findings: readonly Finding[]): string[] => {
  const deferred = findings.filter(
    (finding) => !finding.isSecurity && finding.outcome === 'deferred'
  );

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
