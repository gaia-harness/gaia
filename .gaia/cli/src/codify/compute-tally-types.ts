/**
 * Shapes of the pure tally core (`compute-tally.ts`): the per-PR input record
 * and the computed result.
 */
import type {findingOutcomes} from '../audit/state.js';

export type ClassInventoryEntry = {
  distinct_pr_count: number;
  finding_class: string;
};

/** Where an audit finding was, and what the audit did with it. */
export type FindingLocation = {
  /** The commit that audit ended on; `null` when its run line names none. */
  head: null | string;
  line: null | number;
  outcome: FindingOutcome;
  /** As the finding line writes it: `-` for each run of spaces. */
  path: string;
};

// Severity ordering for the running max: critical > major > minor.
export type Severity = 'critical' | 'major' | 'minor';

export type TallyCandidate = {
  area_tags: string[];
  distinct_pr_count: number;
  /** One place it was found; `null` when no finding of it has a `location`. */
  example: null | TallyExample;
  finding_class: string;
  is_oracle: boolean;
  pr_numbers: number[];
  severity_max: Severity;
};

export type TallyExample = FindingLocation & {pr_number: number};

export type TallyPrRecord = {
  findings: readonly TallyFinding[];
  pr_number: number;
};

export type TallyResult = {
  audited_pr_count: number;
  candidate_count: number;
  candidates: TallyCandidate[];
  /** Counted only: never candidates, and outside `class_inventory`. */
  category_counts: CategoryCount[];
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

/** An audit category that names no root cause, and the distinct PRs carrying it. */
type CategoryCount = {
  category: string;
  distinct_pr_count: number;
};

type FindingOutcome = (typeof findingOutcomes)[number];

type TallyFinding = {
  area_tags: readonly string[];
  finding_class: string;
  /** Never set for a legacy finding, whose block records no path. */
  location?: FindingLocation;
  severity: Severity;
};
