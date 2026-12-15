/**
 * The full loop's deferred findings in the summary comment: tracked work, so
 * they sit under their own heading, outside the accepted residuals span.
 */
import {findingRow} from './comment-attention.js';
import {listText} from './comment-format.js';
import {deferralCriterionText} from './minor-rubric.js';
import type {Finding} from './state.js';

const DEFERRED_HEADING = '## Deferred (tracked)';

// The record keeps no deferral's criterion, so one an earlier run deferred and
// this run re-reported carries none; without a row it would show nowhere.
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
    DEFERRED_HEADING,
    '',
    ...deferred.flatMap((finding) => {
      const key = `class=audit-deferred path=${listText(finding.file) || '-'} line=${finding.line ?? 0}`;

      return findingRow(
        finding,
        ` (${deferralText(finding)}) <!-- gaia-debt-key: v1 ${key} -->`,
        false
      );
    }),
    '',
  ];
};

/** The loop's extra fields on a finding line: authorship, and the deferral criterion. */
export const loopFindingFields = (finding: Finding): string => {
  const authored = finding.isAuthored === true ? 'yes' : 'no';
  const deferred =
    finding.deferral === undefined ?
      ''
    : ` deferred=${finding.deferral.criterion}`;

  return ` authored=${authored}${deferred}`;
};
