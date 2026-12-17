import type {Advisory} from './advisory-model.js';
import {normalizeChain} from './advisory-normalize.js';
import type {AlertRecord, AuditRecord} from './advisory-normalize.js';
/**
 * The join between Dependabot alerts and `pnpm audit` records, and the
 * advisories built from each source.
 */
import {SEVERITY_ORDER} from './advisory-validate.js';
import type {
  AdvisoryRelationship,
  AdvisorySeverity,
} from './advisory-validate.js';

const MAXIMUM_CHAINS = 5;

export const compareStrings = (a: string, b: string): number => {
  if (a < b) return -1;

  return a > b ? 1 : 0;
};

// ---------- join ----------

export const severityRank = (severity: AdvisorySeverity): number =>
  SEVERITY_ORDER.indexOf(severity);

const highestSeverity = (
  severities: readonly AdvisorySeverity[]
): AdvisorySeverity =>
  severities.reduce<AdvisorySeverity>(
    (best, next) => (severityRank(next) < severityRank(best) ? next : best),
    'low'
  );

const chainsOf = (
  records: readonly AuditRecord[]
): {chains: string[][]; pathCount: number} => {
  const seen = new Set<string>();
  const chains: string[][] = [];

  for (const record of records) {
    for (const finding of record.findings) {
      for (const auditPath of finding.paths) {
        if (!seen.has(auditPath)) {
          seen.add(auditPath);
          chains.push(normalizeChain(auditPath));
        }
      }
    }
  }

  return {chains: chains.slice(0, MAXIMUM_CHAINS), pathCount: seen.size};
};

const baseAdvisory = (
  key: string,
  packageName: string,
  severity: AdvisorySeverity
): Advisory => ({
  alerts: [],
  baselineAcknowledged: false,
  baselineIds: [],
  blockedReason: null,
  candidates: [],
  chains: [],
  epssPercentage: null,
  firstPatchedVersion: null,
  ghsa: null,
  insideReleaseAgeWindow: false,
  installedVersions: [],
  key,
  package: packageName,
  parentRange: null,
  parentRangeAdmitsPatch: null,
  patchedVersions: [],
  patchEligibleAt: null,
  pathCount: 0,
  pnpmIds: [],
  relationship: 'n/a',
  scope: 'n/a',
  severity,
  vulnerableRange: null,
});

const groupBy = <TRecord>(
  records: readonly TRecord[],
  keyOf: (record: TRecord) => string
): Map<string, TRecord[]> => {
  const groups = new Map<string, TRecord[]>();

  for (const record of records) {
    const key = keyOf(record);
    const list = groups.get(key);

    if (list === undefined) groups.set(key, [record]);
    else list.push(record);
  }

  return groups;
};

const firstNonNull = <TValue>(
  values: readonly (null | TValue)[]
): null | TValue => values.find((value) => value !== null) ?? null;

const distinctNonNull = (values: readonly (null | string)[]): string[] => [
  ...new Set(values.filter((value) => value !== null)),
];

/**
 * The union of every distinct vulnerable range, so the landed check covers each
 * range npm splits one GHSA into; null when none carries a range.
 */
const unionRange = (values: readonly (null | string)[]): null | string => {
  const ranges = distinctNonNull(values);

  return ranges.length === 0 ? null : ranges.join(' || ');
};

/**
 * The single patched version the records agree on. Records that disagree (one
 * per vulnerable range) have no one patch that fixes them all, so the answer is
 * null rather than a partial patch; `patchedVersionsOf` tells that case apart
 * from an advisory with no patch at all.
 */
const agreedPatchedVersion = (
  values: readonly (null | string)[]
): null | string => {
  const versions = distinctNonNull(values);

  return versions.length === 1 ? (versions[0] ?? null) : null;
};

/** Every distinct patched version, one per vulnerable range, sorted. */
const patchedVersionsOf = (values: readonly (null | string)[]): string[] =>
  distinctNonNull(values).toSorted(compareStrings);

/**
 * One advisory per GHSA and package among the alerts, enriched with pnpm ids
 * and chains from the audit records carrying the same GHSA and package. A GHSA
 * spanning several packages yields one advisory each, all sharing the GHSA as
 * their key, so each package gets its own landed check and alert list.
 */
export const joinAuditToAlerts = (
  alerts: readonly AlertRecord[],
  audit: readonly AuditRecord[]
): Advisory[] =>
  [
    ...groupBy(
      alerts,
      (alert) => `${alert.ghsa}\u0000${alert.package}`
    ).values(),
  ].map((group) => {
    const [first] = group as [AlertRecord, ...AlertRecord[]];
    const {ghsa, package: packageName, relationship, scope} = first;
    const joined = audit.filter(
      (record) => record.ghsa === ghsa && record.package === packageName
    );
    const {chains, pathCount} = chainsOf(joined);

    return {
      ...baseAdvisory(
        ghsa,
        packageName,
        highestSeverity(group.map((alert) => alert.severity))
      ),
      alerts: group
        .map((alert) => ({
          manifestPath: alert.manifestPath,
          number: alert.number,
        }))
        .toSorted((a, b) => a.number - b.number),
      chains,
      epssPercentage: firstNonNull(group.map((alert) => alert.epssPercentage)),
      firstPatchedVersion: agreedPatchedVersion([
        ...group.map((alert) => alert.firstPatchedVersion),
        ...joined.map((record) => record.firstPatchedVersion),
      ]),
      ghsa,
      patchedVersions: patchedVersionsOf([
        ...group.map((alert) => alert.firstPatchedVersion),
        ...joined.map((record) => record.firstPatchedVersion),
      ]),
      pathCount,
      pnpmIds: joined.map((record) => record.id).toSorted((a, b) => a - b),
      relationship,
      scope:
        group.some((alert) => alert.scope === 'runtime') ? 'runtime' : scope,
      vulnerableRange: unionRange([
        ...group.map((alert) => alert.vulnerableRange),
        ...joined.map((record) => record.vulnerableRange),
      ]),
    };
  });

const relationshipFromChain = (
  chain: readonly string[] | undefined
): AdvisoryRelationship => {
  if (chain === undefined) return 'n/a';

  return chain.length === 2 ? 'direct' : 'transitive';
};

const auditKeyOf = (record: AuditRecord): string =>
  record.ghsa ?? `pnpm:${String(record.id)}`;

/** The distinct keys of the audit records, sorted. */
export const auditKeysOf = (audit: readonly AuditRecord[]): string[] => {
  const keys = [...new Set(audit.map(auditKeyOf))];

  return keys.toSorted(compareStrings);
};

/**
 * One advisory per key and package among the audit records (the key is the
 * GHSA id, or `pnpm:<id>` for a record with none), for the fallback source.
 */
export const advisoriesFromAudit = (
  audit: readonly AuditRecord[]
): Advisory[] =>
  [
    ...groupBy(
      audit,
      (record) => `${auditKeyOf(record)}\u0000${record.package}`
    ).values(),
  ].map((group) => {
    const [first] = group as [AuditRecord, ...AuditRecord[]];
    const key = auditKeyOf(first);
    const {chains, pathCount} = chainsOf(group);

    return {
      ...baseAdvisory(
        key,
        first.package,
        highestSeverity(group.map((record) => record.severity))
      ),
      chains,
      firstPatchedVersion: agreedPatchedVersion(
        group.map((record) => record.firstPatchedVersion)
      ),
      ghsa: first.ghsa,
      patchedVersions: patchedVersionsOf(
        group.map((record) => record.firstPatchedVersion)
      ),
      pathCount,
      pnpmIds: group.map((record) => record.id).toSorted((a, b) => a - b),
      relationship: relationshipFromChain(chains[0]),
      vulnerableRange: unionRange(
        group.map((record) => record.vulnerableRange)
      ),
    };
  });
