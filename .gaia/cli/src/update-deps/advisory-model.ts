/**
 * The advisories payload model: the payload and advisory types, the baseline,
 * the candidate classifier, ranking, and the count. Record validation lives in
 * `advisory-normalize.ts`, the join in `advisory-join.ts`.
 */
import {compareStrings, severityRank} from './advisory-join.js';
import type {AdvisoryReasonToken} from './advisory-reasons.js';
import type {
  AdvisoryRelationship,
  AdvisoryScope,
  AdvisorySeverity,
} from './advisory-validate.js';

/** The JSON payload `gaia update-deps advisories --emit` writes. */
export type AdvisoriesPayload = {
  advisories: Advisory[];
  auditAvailable: boolean;
  /**
   * Every key the `pnpm audit` run reported, sorted and distinct, whether or
   * not an alert backs it; empty when the audit did not run or failed.
   */
  auditKeys: string[];
  count: null | number;
  dismissedGhsas: string[];
  generatedAt: string;
  reasons: AdvisoryReasonToken[];
  reasonText: string;
  rejectedCount: number;
  source: AdvisorySource;
  version: 1;
};

/** One advisory in the payload, keyed by GHSA id (or `pnpm:<id>`). */
export type Advisory = {
  alerts: AdvisoryAlertReference[];
  baselineAcknowledged: boolean;
  baselineIds: number[];
  blockedReason: BlockedReason | null;
  candidates: AdvisoryCandidate[];
  chains: string[][];
  epssPercentage: null | number;
  firstPatchedVersion: null | string;
  ghsa: null | string;
  insideReleaseAgeWindow: boolean;
  installedVersions: string[];
  key: string;
  package: string;
  parentRange: null | string;
  parentRangeAdmitsPatch: boolean | null;
  patchedVersions: string[];
  patchEligibleAt: null | string;
  pathCount: number;
  pnpmIds: number[];
  relationship: AdvisoryRelationship;
  scope: AdvisoryScope;
  severity: AdvisorySeverity;
  vulnerableRange: null | string;
};

/** Package names a `--updates` payload offers, by wave. */
export type UpdateOffers = {
  waveA: ReadonlySet<string>;
  waveB: ReadonlySet<string>;
};

type AdvisoryAlertReference = {manifestPath: string; number: number};

type AdvisoryCandidate =
  | 'chain-head-in-run'
  | 'chain-head-major'
  | 'chain-head-minor'
  | 'in-range-refresh'
  | 'override';

type AdvisorySource = 'dependabot' | 'pnpm-audit' | 'unavailable';

type BlockedReason = 'no-patch' | 'release-age' | 'split-patch';

// ---------- baseline ----------

/**
 * Baseline ids that map to this advisory through its pnpm ids. An id is never
 * matched by module name: an id that maps to no pnpm record matches nothing.
 */
export const applyBaseline = (
  advisory: Advisory,
  acknowledged: ReadonlySet<number>
): Advisory => {
  const baselineIds = advisory.pnpmIds.filter((id) => acknowledged.has(id));

  return {
    ...advisory,
    baselineAcknowledged:
      advisory.pnpmIds.length > 0 &&
      baselineIds.length === advisory.pnpmIds.length,
    baselineIds,
  };
};

// ---------- classifier ----------

/**
 * Candidate resolutions for an advisory, in the order /update-deps tries them.
 * `applySet` is the set of package names the human's decision applies; the
 * advisories verb passes an empty set because it runs before that decision,
 * and the skill re-applies this rule once the decision is known.
 */
export const classifyCandidates = (
  advisory: Advisory,
  updates: UpdateOffers,
  applySet: ReadonlySet<string>
): Pick<Advisory, 'blockedReason' | 'candidates'> => {
  const splitPatch =
    advisory.firstPatchedVersion === null &&
    advisory.patchedVersions.length > 1;

  if (advisory.firstPatchedVersion === null && !splitPatch) {
    return {blockedReason: 'no-patch', candidates: []};
  }

  if (advisory.insideReleaseAgeWindow) {
    return {blockedReason: 'release-age', candidates: []};
  }

  const head = advisory.chains[0]?.[1];
  const candidates: AdvisoryCandidate[] = [];

  if (advisory.parentRangeAdmitsPatch !== false) {
    candidates.push('in-range-refresh');
  }

  const headInRun = head !== undefined && applySet.has(head);
  const headMinor = !headInRun && head !== undefined && updates.waveA.has(head);

  if (headInRun) candidates.push('chain-head-in-run');
  else if (headMinor) candidates.push('chain-head-minor');

  // One floor cannot cover ranges patched at different versions.
  if (!splitPatch) candidates.push('override');

  if (
    !headInRun &&
    !headMinor &&
    head !== undefined &&
    updates.waveB.has(head)
  ) {
    candidates.push('chain-head-major');
  }

  return {blockedReason: splitPatch ? 'split-patch' : null, candidates};
};

// ---------- ranking and count ----------

const compareEpss = (a: null | number, b: null | number): number => {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;

  return b - a;
};

/** Severity, then EPSS descending with null last, then key ascending. */
export const rankAdvisories = (advisories: readonly Advisory[]): Advisory[] =>
  advisories.toSorted(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      compareEpss(a.epssPercentage, b.epssPercentage) ||
      compareStrings(a.key, b.key) ||
      compareStrings(a.package, b.package)
  );

/**
 * The payload count: distinct keys over every alert advisory (the baseline is
 * ignored there, since an alert is accepted by dismissing it) and every audit
 * advisory the baseline has not acknowledged. A key in both sets, or spanning
 * several packages, counts once.
 */
export const countAdvisories = (
  alertAdvisories: readonly Advisory[],
  auditAdvisories: readonly Advisory[]
): number =>
  new Set(
    [
      ...alertAdvisories,
      ...auditAdvisories.filter((advisory) => !advisory.baselineAcknowledged),
    ].map((advisory) => advisory.key)
  ).size;
