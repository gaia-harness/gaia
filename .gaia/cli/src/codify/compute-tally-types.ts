/**
 * Shapes of the pure tally core (`compute-tally.ts`): the per-PR input record
 * and the computed result.
 */
export type ClassInventoryEntry = {
  distinct_pr_count: number;
  finding_class: string;
};

// Severity ordering for the running max: critical > major > minor.
export type Severity = 'critical' | 'major' | 'minor';

export type TallyCandidate = {
  area_tags: string[];
  distinct_pr_count: number;
  finding_class: string;
  is_oracle: boolean;
  pr_numbers: number[];
  severity_max: Severity;
};

export type TallyPrRecord = {
  findings: readonly TallyFinding[];
  pr_number: number;
};

export type TallyResult = {
  audited_pr_count: number;
  candidate_count: number;
  candidates: TallyCandidate[];
  class_inventory: ClassInventoryEntry[];
  /** At-threshold, uncovered seeded classes a decline suppresses. */
  team_declined: TallyCandidate[];
  unclassified: null | UnclassifiedSignal;
  unclassified_window_count: null | number;
  window_days: number;
};

// The single classless recurrence signal (one stable key, cardinality one):
// every `holistic/unclassified` finding in a PR collapses under this one
// bucket regardless of how many there are.
export type UnclassifiedSignal = {
  area_tags: string[];
  distinct_pr_count: number;
  pr_numbers: number[];
  severity_max: Severity;
};

type TallyFinding = {
  area_tags: readonly string[];
  finding_class: string;
  severity: Severity;
};
