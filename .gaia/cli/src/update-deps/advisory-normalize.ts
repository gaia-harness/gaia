/**
 * Field selection and validation of raw Dependabot and `pnpm audit` records.
 *
 * Field selection is an allowlist: a record is read only through the fields
 * named here, so summary, description, references, and every other free-text
 * field never reach a value that can be emitted. Each kept value is validated;
 * a record with one failing value is dropped whole and counted as rejected,
 * except the optional EPSS percentage, which reads as null when invalid.
 */
import semver from 'semver';
import {
  isGhsaId,
  isManifestPath,
  isNpmPackageName,
  isPositiveInteger,
  isRangeString,
  isSemverVersion,
  normalizeRelationship,
  normalizeScope,
  normalizeSeverity,
  toSemverRange,
} from './advisory-validate.js';
import type {
  AdvisoryRelationship,
  AdvisoryScope,
  AdvisorySeverity,
} from './advisory-validate.js';

/** A validated Dependabot alert, reduced to the allowlisted fields. */
export type AlertRecord = {
  epssPercentage: null | number;
  firstPatchedVersion: null | string;
  ghsa: string;
  manifestPath: string;
  number: number;
  package: string;
  relationship: AdvisoryRelationship;
  scope: AdvisoryScope;
  severity: AdvisorySeverity;
  vulnerableRange: null | string;
};

/** A validated `pnpm audit` advisory, reduced to the allowlisted fields. */
export type AuditRecord = {
  findings: AuditFinding[];
  firstPatchedVersion: null | string;
  ghsa: null | string;
  id: number;
  package: string;
  severity: AdvisorySeverity;
  vulnerableRange: null | string;
};

export type NormalizeResult<TRecord> = {
  records: TRecord[];
  rejectedCount: number;
};

type AuditFinding = {paths: string[]; version: string};

/** A field read: the validated value, or a rejection of the whole record. */
type FieldRead<TValue> = {ok: false} | {ok: true; value: TValue};

const REJECTED: {ok: false} = {ok: false};

const accept = <TValue>(value: TValue): FieldRead<TValue> => ({
  ok: true,
  value,
});

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const field = (value: unknown, key: string): unknown =>
  isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;

// ---------- field readers ----------

/** A nullable range: null or absent is null, anything else must validate. */
const readOptionalRange = (value: unknown): FieldRead<null | string> => {
  if (value === null || value === undefined) return accept(null);

  return isRangeString(value) ? accept(value) : REJECTED;
};

const readAlertFirstPatched = (value: unknown): FieldRead<null | string> => {
  if (value === null || value === undefined) return accept(null);
  if (!isRecord(value)) return REJECTED;

  const identifier = field(value, 'identifier');

  if (identifier === null || identifier === undefined) return accept(null);

  return isSemverVersion(identifier) ? accept(identifier) : REJECTED;
};

const readEpss = (advisory: unknown): null | number => {
  const epss = field(advisory, 'epss');
  const entry = Array.isArray(epss) ? (epss as unknown[])[0] : epss;
  const percentage = field(entry, 'percentage');

  return (
      typeof percentage === 'number' &&
        Number.isFinite(percentage) &&
        percentage >= 0 &&
        percentage <= 1
    ) ?
      percentage
    : null;
};

/** The first patched version of a pnpm `patched_versions` range. */
const readAuditFirstPatched = (value: unknown): FieldRead<null | string> => {
  const range = readOptionalRange(value);

  if (!range.ok || range.value === null) return range;

  return accept(semver.minVersion(toSemverRange(range.value))?.version ?? null);
};

// ---------- alerts ----------

const normalizeAlert = (raw: unknown): AlertRecord | null => {
  const dependency = field(raw, 'dependency');
  const advisory = field(raw, 'security_advisory');
  const vulnerability = field(raw, 'security_vulnerability');
  const number = field(raw, 'number');
  const packageName = field(field(dependency, 'package'), 'name');
  const manifestPath = field(dependency, 'manifest_path');
  const ghsa = field(advisory, 'ghsa_id');
  const severity = normalizeSeverity(
    field(advisory, 'severity') ?? field(vulnerability, 'severity')
  );
  const scope = normalizeScope(field(dependency, 'scope'));
  const relationship = normalizeRelationship(field(dependency, 'relationship'));
  const vulnerableRange = readOptionalRange(
    field(vulnerability, 'vulnerable_version_range')
  );
  const firstPatchedVersion = readAlertFirstPatched(
    field(vulnerability, 'first_patched_version')
  );

  if (
    !isPositiveInteger(number) ||
    !isNpmPackageName(packageName) ||
    !isManifestPath(manifestPath) ||
    !isGhsaId(ghsa) ||
    severity === null ||
    scope === null ||
    relationship === null ||
    !vulnerableRange.ok ||
    !firstPatchedVersion.ok
  ) {
    return null;
  }

  return {
    epssPercentage: readEpss(advisory),
    firstPatchedVersion: firstPatchedVersion.value,
    ghsa,
    manifestPath,
    number,
    package: packageName,
    relationship,
    scope,
    severity,
    vulnerableRange: vulnerableRange.value,
  };
};

const isNpmAlertInState = (
  entry: unknown,
  states: ReadonlySet<string>
): boolean => {
  const state = field(entry, 'state');
  const ecosystem = field(
    field(field(entry, 'dependency'), 'package'),
    'ecosystem'
  );

  return typeof state === 'string' && states.has(state) && ecosystem === 'npm';
};

/**
 * Validated alerts whose `state` is one of `states` and whose ecosystem is
 * npm. A record in another state or ecosystem is skipped, not rejected: the
 * query already asked for these, so a stray one is noise, not hostile input.
 */
export const normalizeAlerts = (
  raw: readonly unknown[],
  states: ReadonlySet<string>
): NormalizeResult<AlertRecord> => {
  const records: AlertRecord[] = [];
  let rejectedCount = 0;

  for (const entry of raw.filter((candidate) =>
    isNpmAlertInState(candidate, states)
  )) {
    const record = normalizeAlert(entry);

    if (record === null) rejectedCount += 1;
    else records.push(record);
  }

  return {records, rejectedCount};
};

// ---------- pnpm audit ----------

const isChainSegment = (segment: string, index: number): boolean =>
  index === 0 ?
    segment === '.' || isManifestPath(segment)
  : isNpmPackageName(segment);

/** Split a pnpm audit path on `>`; segment 0 is the importer, verbatim. */
export const normalizeChain = (auditPath: string): string[] =>
  auditPath.split('>');

const isValidAuditPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 4096 &&
  normalizeChain(value).every((segment, index) =>
    isChainSegment(segment, index)
  ) &&
  normalizeChain(value).length >= 2;

const readFindings = (value: unknown): FieldRead<AuditFinding[]> => {
  if (value === null || value === undefined) return accept([]);
  if (!Array.isArray(value)) return REJECTED;

  const findings: AuditFinding[] = [];

  for (const entry of value as unknown[]) {
    const version = field(entry, 'version');
    const paths = field(entry, 'paths') ?? [];

    if (!isSemverVersion(version) || !Array.isArray(paths)) return REJECTED;

    const typedPaths = paths as unknown[];

    if (!typedPaths.every((candidate) => isValidAuditPath(candidate))) {
      return REJECTED;
    }

    findings.push({paths: typedPaths, version});
  }

  return accept(findings);
};

const normalizeAuditAdvisory = (raw: unknown): AuditRecord | null => {
  const id = field(raw, 'id');
  const ghsaValue = field(raw, 'github_advisory_id');
  const packageName = field(raw, 'module_name');
  const severity = normalizeSeverity(field(raw, 'severity'));
  const vulnerableRange = readOptionalRange(field(raw, 'vulnerable_versions'));
  const firstPatchedVersion = readAuditFirstPatched(
    field(raw, 'patched_versions')
  );
  const findings = readFindings(field(raw, 'findings'));
  const ghsaValid =
    ghsaValue === null || ghsaValue === undefined || isGhsaId(ghsaValue);

  if (
    !isPositiveInteger(id) ||
    !ghsaValid ||
    !isNpmPackageName(packageName) ||
    severity === null ||
    !vulnerableRange.ok ||
    !firstPatchedVersion.ok ||
    !findings.ok
  ) {
    return null;
  }

  return {
    findings: findings.value,
    firstPatchedVersion: firstPatchedVersion.value,
    ghsa: isGhsaId(ghsaValue) ? ghsaValue : null,
    id,
    package: packageName,
    severity,
    vulnerableRange: vulnerableRange.value,
  };
};

/** Validated advisories from a parsed `pnpm audit --json` report. */
export const normalizePnpmAudit = (
  report: unknown
): NormalizeResult<AuditRecord> => {
  const advisories = field(report, 'advisories');
  const records: AuditRecord[] = [];
  let rejectedCount = 0;

  if (!isRecord(advisories)) return {records, rejectedCount};

  for (const entry of Object.values(advisories)) {
    const record = normalizeAuditAdvisory(entry);

    if (record === null) rejectedCount += 1;
    else records.push(record);
  }

  return {records, rejectedCount};
};
