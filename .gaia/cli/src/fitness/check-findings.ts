import type {
  Category,
  CheckReport,
  Finding,
  Ownership,
  RuleDefinition,
} from './types.js';

const UPSTREAM_REMEDIATION =
  'GAIA ships this file; run /update-gaia to take the upstream fix.';

const FIXABLE_CATEGORIES: ReadonlySet<Category> = new Set([
  'claudemd',
  'hooks',
  'rules',
  'settings',
]);

export const LINTED_OWNERSHIPS: ReadonlySet<Ownership> = new Set([
  'adopter',
  'gaia-shipped',
  'unknown',
]);

export const buildFinding = (
  rule: Pick<RuleDefinition, 'category' | 'ruleId' | 'severity'>,
  raw: {file: string; line: number; message: string; remediation: string},
  ownership: Ownership
): Finding => ({
  /* eslint-disable perfectionist/sort-objects -- the printed key order is part of the report contract */
  rule_id: rule.ruleId,
  category: rule.category,
  severity: rule.severity,
  file: raw.file,
  line: raw.line,
  message: raw.message,
  remediation: raw.remediation,
  ownership,
  fixable:
    FIXABLE_CATEGORIES.has(rule.category) &&
    rule.severity !== 'info' &&
    ownership === 'adopter',
  /* eslint-enable perfectionist/sort-objects */
});

/** Drops third-party and ignored findings; gaia-shipped ones outside `all` scope become upstream notes. */
export const partitionFindings = (
  rawFindings: readonly Finding[],
  scope: CheckReport['scope']
): {graded: Finding[]; upstream: Finding[]} => {
  const graded: Finding[] = [];
  const upstream: Finding[] = [];

  for (const finding of rawFindings) {
    if (finding.ownership === 'gaia-shipped' && scope !== 'all') {
      upstream.push({...finding, remediation: UPSTREAM_REMEDIATION});
    } else if (
      finding.ownership !== 'third-party' &&
      finding.ownership !== 'ignored'
    ) {
      graded.push(finding);
    }
  }

  return {graded, upstream};
};
