/**
 * Pure tally core for the policy-memory loop.
 *
 * Turns recorded Code Audit Team findings (already extracted from the
 * machine-readable PR-comment blocks of the rolling window) into the candidate
 * list the statusline nudge and `/gaia-codify` consume. No I/O lives
 * here: the caller resolves the PR window, parses the comment blocks, and wires
 * the suppression inputs (promoted rules, declines) as predicates.
 *
 * A finding_class becomes a candidate once it recurs across at least
 * `RECURRENCE_THRESHOLD` DISTINCT PRs, at any severity, is not already covered
 * by a promoted rule, and is not currently suppressed by a decline (committed store or legacy ledger).
 * `severity_max` is a running max across the recurrence, not an eligibility
 * gate. A classless finding (the `holistic/unclassified` fallback, or any
 * class outside the built-in and project vocabulary) recurs the same way but
 * routes to the separate `unclassified` signal instead: it is never a
 * candidate and never covered, but it is subject to a decline's
 * suppression, so a maintainer who seeds the vocabulary a cluster was missing
 * can discharge the signal rather than see it re-surface every tally. Findings repeated within a single PR still collapse to one
 * distinct-PR increment either way.
 *
 * An audit category that names no root cause is neither: unrelated findings
 * share it, so it is reported in `category_counts` and nowhere else.
 *
 * `class_inventory` carries every other non-fallback, uncovered, unsuppressed class
 * the window counted at least once, below-threshold classes included, so a
 * review snapshot holds the full picture and a class crossing the threshold
 * later reads as a rise rather than a "new pattern". `audited_pr_count` is
 * the window's denominator (`prs.length`), passed to `suppressedClass`
 * alongside each class's own count so a decline can compare shares
 * instead of raw counts.
 */
import {
  auditCategoryOf,
  EMPTY_FINDING_CLASS_VOCABULARY,
  isOracleFindingClass,
  OUT_OF_SCOPE_FALLBACK_FINDING_CLASS,
} from '../schemas/finding-class.js';
import type {FindingClassVocabulary} from '../schemas/finding-class.js';
import {aggregateByClass} from './compute-tally-aggregate.js';
import type {ClassAggregate} from './compute-tally-aggregate.js';
import type {
  ClassInventoryEntry,
  TallyCandidate,
  TallyPrRecord,
  TallyResult,
  UnclassifiedSignal,
} from './compute-tally-types.js';

const RECURRENCE_THRESHOLD = 3;

export type ComputeTallyArgs = {
  /** True when a promoted rule already covers the class (drop it). */
  coveredClass: (findingClass: string) => boolean;
  prs: readonly TallyPrRecord[];
  /**
   * True when a decline (committed store or legacy ledger) suppresses the class at this PR count out of
   * this audited-PR denominator (the window's total audited-PR count, passed
   * unconditionally so the share-based rule can compare against it).
   */
  suppressedClass: (
    findingClass: string,
    currentPrCount: number,
    currentAuditedPrCount: number
  ) => boolean;
  /** The project's own classes and oracle prefixes; built-ins only when absent. */
  vocabulary?: FindingClassVocabulary;
  windowDays: number;
};

// tally-semantics:start
type FallbackOutcome = {
  unclassified: null | UnclassifiedSignal;
  unclassifiedWindowCount: null | number;
};

type FallbackOutcomeArgs = {
  aggregate: ClassAggregate;
  atThreshold: boolean;
  distinctPrCount: number;
  suppressed: boolean;
};

// The classless bucket is never covered and never a candidate, but its
// surfacing is gated by a decline's suppression like every seeded
// class, and it never joins the inventory of seeded classes.
const fallbackOutcome = ({
  aggregate,
  atThreshold,
  distinctPrCount,
  suppressed,
}: FallbackOutcomeArgs): FallbackOutcome => ({
  unclassified:
    atThreshold && !suppressed ?
      {
        area_tags: aggregate.areaTags,
        distinct_pr_count: distinctPrCount,
        pr_numbers: aggregate.prNumbers,
        severity_max: aggregate.severityMax,
      }
    : null,
  unclassifiedWindowCount:
    distinctPrCount >= 1 && !suppressed ? distinctPrCount : null,
});

type SeededEntry = {
  candidate: null | TallyCandidate;
  inventoryEntry: ClassInventoryEntry | null;
  teamDeclined: null | TallyCandidate;
};

type SeededEntryArgs = {
  aggregate: ClassAggregate;
  atThreshold: boolean;
  covered: boolean;
  distinctPrCount: number;
  findingClass: string;
  isOracle: boolean;
  suppressed: boolean;
};

const seededEntry = ({
  aggregate,
  atThreshold,
  covered,
  distinctPrCount,
  findingClass,
  isOracle,
  suppressed,
}: SeededEntryArgs): SeededEntry => {
  const eligible = !covered && !suppressed;
  const entry: TallyCandidate = {
    area_tags: aggregate.areaTags,
    distinct_pr_count: distinctPrCount,
    example: aggregate.example,
    finding_class: findingClass,
    is_oracle: isOracle,
    pr_numbers: aggregate.prNumbers,
    severity_max: aggregate.severityMax,
  };

  return {
    candidate: atThreshold && eligible ? entry : null,
    inventoryEntry:
      distinctPrCount >= 1 && eligible ?
        {distinct_pr_count: distinctPrCount, finding_class: findingClass}
      : null,
    teamDeclined: atThreshold && !covered && suppressed ? entry : null,
  };
};

type ClassOutcome = FallbackOutcome & SeededEntry;

type ClassOutcomeArgs = {
  aggregate: ClassAggregate;
  auditedPrCount: number;
  coveredClass: ComputeTallyArgs['coveredClass'];
  findingClass: string;
  suppressedClass: ComputeTallyArgs['suppressedClass'];
  vocabulary: FindingClassVocabulary;
};

// One class's full disposition (candidate, inventory entry, and/or the
// fallback signal), so the loop in `computeTally` stays a flat sequence of
// null-checks rather than branching on the fallback class itself.
const classOutcome = ({
  aggregate,
  auditedPrCount,
  coveredClass,
  findingClass,
  suppressedClass,
  vocabulary,
}: ClassOutcomeArgs): ClassOutcome => {
  const distinctPrCount = aggregate.prNumbers.length;
  const atThreshold = distinctPrCount >= RECURRENCE_THRESHOLD;
  // Below-threshold keys are never queried: a class under the recurrence
  // threshold is neither a candidate nor team-declined, so a decline has
  // nothing to suppress there.
  const suppressed =
    atThreshold ?
      suppressedClass(findingClass, distinctPrCount, auditedPrCount)
    : false;

  if (findingClass === OUT_OF_SCOPE_FALLBACK_FINDING_CLASS) {
    return {
      candidate: null,
      inventoryEntry: null,
      teamDeclined: null,
      ...fallbackOutcome({aggregate, atThreshold, distinctPrCount, suppressed}),
    };
  }

  return {
    ...seededEntry({
      aggregate,
      atThreshold,
      covered: coveredClass(findingClass),
      distinctPrCount,
      findingClass,
      isOracle: isOracleFindingClass(findingClass, vocabulary),
      suppressed,
    }),
    unclassified: null,
    unclassifiedWindowCount: null,
  };
};

export const computeTally = ({
  coveredClass,
  prs,
  suppressedClass,
  vocabulary = EMPTY_FINDING_CLASS_VOCABULARY,
  windowDays,
}: ComputeTallyArgs): TallyResult => {
  const byClass = aggregateByClass(prs, vocabulary);
  const auditedPrCount = prs.length;

  const classes = [...byClass].filter(
    ([findingClass]) => auditCategoryOf(findingClass) === undefined
  );
  const categoryCounts = [...byClass].flatMap(([findingClass, aggregate]) => {
    const category = auditCategoryOf(findingClass);

    return category === undefined ?
        []
      : [{category, distinct_pr_count: aggregate.prNumbers.length}];
  });

  const candidates: TallyCandidate[] = [];
  const classInventory: ClassInventoryEntry[] = [];
  const teamDeclined: TallyCandidate[] = [];
  let unclassified: null | UnclassifiedSignal = null;
  let unclassifiedWindowCount: null | number = null;

  for (const [findingClass, aggregate] of classes) {
    const outcome = classOutcome({
      aggregate,
      auditedPrCount,
      coveredClass,
      findingClass,
      suppressedClass,
      vocabulary,
    });

    if (outcome.candidate !== null) candidates.push(outcome.candidate);
    if (outcome.teamDeclined !== null) teamDeclined.push(outcome.teamDeclined);

    if (outcome.inventoryEntry !== null) {
      classInventory.push(outcome.inventoryEntry);
    }
    if (outcome.unclassified !== null) unclassified = outcome.unclassified;

    if (outcome.unclassifiedWindowCount !== null) {
      unclassifiedWindowCount = outcome.unclassifiedWindowCount;
    }
  }

  return {
    audited_pr_count: auditedPrCount,
    candidate_count: candidates.length,
    candidates,
    category_counts: categoryCounts,
    class_inventory: classInventory,
    team_declined: teamDeclined,
    unclassified,
    unclassified_window_count: unclassifiedWindowCount,
    window_days: windowDays,
  };
};
// tally-semantics:end
