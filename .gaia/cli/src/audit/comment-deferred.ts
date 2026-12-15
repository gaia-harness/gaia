/**
 * The full loop's deferred findings in the summary comment: tracked work, so
 * they sit under their own heading, outside the accepted residuals span.
 */
import {findingRow} from './comment-attention.js';
import {listText} from './comment-format.js';
import {deferralCriterionText} from './minor-rubric.js';
import type {Finding} from './state.js';

export const DEFERRED_HEADING = '## Deferred (tracked)';

/** The deferred section, with a debt key per row; empty when nothing was deferred. */
export const deferredSection = (findings: readonly Finding[]): string[] => {
  const deferred = findings.flatMap((finding) =>
    (
      !finding.isSecurity &&
      finding.outcome === 'deferred' &&
      finding.deferral !== undefined
    ) ?
      [{deferral: finding.deferral, finding}]
    : []
  );

  if (deferred.length === 0) return [];

  return [
    DEFERRED_HEADING,
    '',
    ...deferred.flatMap(({deferral: {by, criterion}, finding}) => {
      const reason = `criterion ${criterion}, by the ${by}: ${deferralCriterionText[criterion]}`;
      const key = `class=audit-deferred path=${listText(finding.file) || '-'} line=${finding.line ?? 0}`;

      return findingRow(
        finding,
        ` (${reason}) <!-- gaia-debt-key: v1 ${key} -->`,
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
