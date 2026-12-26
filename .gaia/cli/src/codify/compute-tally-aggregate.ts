/**
 * Per-class aggregation for `computeTally`: collapses each PR's findings to one
 * key-level record, then folds the window's PRs into per-class aggregates.
 */
import {
  isValidFindingClass,
  OUT_OF_SCOPE_FALLBACK_FINDING_CLASS,
  resolveAuditClass,
} from '../schemas/finding-class.js';
import type {FindingClassVocabulary} from '../schemas/finding-class.js';
import type {
  Severity,
  TallyExample,
  TallyPrRecord,
} from './compute-tally-types.js';

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 3,
  major: 2,
  minor: 1,
};

const maxSeverity = (a: Severity, b: Severity): Severity =>
  SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;

// A fixed finding shows its defect as a diff, so it beats a newer one. The audit
// ruled a disputed one no defect, so any other beats it.
const exampleRank = ({outcome}: TallyExample): number => {
  if (outcome === 'fixed') return 2;

  return outcome === 'disputed' ? 0 : 1;
};

const betterExample = (
  a: null | TallyExample,
  b: null | TallyExample
): null | TallyExample => {
  if (a === null || b === null) return a ?? b;

  const rankDifference = exampleRank(b) - exampleRank(a);

  if (rankDifference !== 0) return rankDifference > 0 ? b : a;

  return b.pr_number > a.pr_number ? b : a;
};

export type ClassAggregate = {
  areaTags: string[];
  example: null | TallyExample;
  prNumbers: number[];
  severityMax: Severity;
};

type PerPrCollapse = {
  areaTags: Map<string, Set<string>>;
  examples: Map<string, null | TallyExample>;
  severity: Map<string, Severity>;
};

// tally-semantics:start
// Collapses one PR's findings into per-key aggregates so a key counts once
// per PR regardless of how many findings carry it, tracking the PR-local
// severity max (running max across critical > major > minor) and the
// union of area tags seen for it. An audit category that holds a closed class
// is keyed as that class. A key is either a valid finding_class or
// the `OUT_OF_SCOPE_FALLBACK_FINDING_CLASS` constant, standing in for the
// classless "unclassified" bucket. A free-text or unseeded finding_class
// counts under that bucket too: the finding happened, only its class is
// unknown, so it must not vanish from the tally.
const collapsePr = (
  pr: TallyPrRecord,
  vocabulary: FindingClassVocabulary
): PerPrCollapse => {
  const severity = new Map<string, Severity>();
  const areaTags = new Map<string, Set<string>>();
  const examples = new Map<string, null | TallyExample>();

  for (const finding of pr.findings) {
    const findingClass = resolveAuditClass(finding.finding_class, vocabulary);
    const key =
      isValidFindingClass(findingClass, vocabulary) ? findingClass : (
        OUT_OF_SCOPE_FALLBACK_FINDING_CLASS
      );
    const existing = severity.get(key);

    severity.set(
      key,
      existing === undefined ?
        finding.severity
      : maxSeverity(existing, finding.severity)
    );

    const tags = areaTags.get(key) ?? new Set<string>();

    for (const tag of finding.area_tags) tags.add(tag);
    areaTags.set(key, tags);

    examples.set(
      key,
      betterExample(
        examples.get(key) ?? null,
        finding.location === undefined ?
          null
        : {...finding.location, pr_number: pr.pr_number}
      )
    );
  }

  return {areaTags, examples, severity};
};

type MergeAggregateArgs = {
  byClass: Map<string, ClassAggregate>;
  example: null | TallyExample;
  findingClass: string;
  prNumber: number;
  severity: Severity;
  tags: ReadonlySet<string>;
};

// Merges one PR's collapsed severity/tags for a class into its running
// aggregate, creating the aggregate on first sight and otherwise taking the
// running max of the aggregate's severity against this PR's local severity.
const mergeAggregate = ({
  byClass,
  example,
  findingClass,
  prNumber,
  severity,
  tags,
}: MergeAggregateArgs): void => {
  const existing = byClass.get(findingClass);
  const aggregate: ClassAggregate = existing ?? {
    areaTags: [],
    example: null,
    prNumbers: [],
    severityMax: severity,
  };

  if (existing !== undefined) {
    aggregate.severityMax = maxSeverity(aggregate.severityMax, severity);
  }

  aggregate.prNumbers.push(prNumber);
  aggregate.example = betterExample(aggregate.example, example);

  const seenTags = new Set(aggregate.areaTags);

  for (const tag of tags) {
    if (!seenTags.has(tag)) {
      aggregate.areaTags.push(tag);
      seenTags.add(tag);
    }
  }

  byClass.set(findingClass, aggregate);
};

/**
 * Folds the window's PRs into a per-key aggregate, where the key is either a
 * valid finding_class or the `OUT_OF_SCOPE_FALLBACK_FINDING_CLASS` constant
 * standing in for the classless "unclassified" bucket. A key is counted at
 * most once per PR (same-key collapse): repeated findings under one key
 * inside a single PR contribute a single distinct-PR increment. Free-text /
 * unseeded finding_class values fold into the classless bucket.
 */
export const aggregateByClass = (
  prs: readonly TallyPrRecord[],
  vocabulary: FindingClassVocabulary
): Map<string, ClassAggregate> => {
  const byClass = new Map<string, ClassAggregate>();

  for (const pr of prs) {
    const {areaTags, examples, severity} = collapsePr(pr, vocabulary);

    for (const [findingClass, findingSeverity] of severity) {
      mergeAggregate({
        byClass,
        example: examples.get(findingClass) ?? null,
        findingClass,
        prNumber: pr.pr_number,
        severity: findingSeverity,
        tags: areaTags.get(findingClass) ?? new Set<string>(),
      });
    }
  }

  return byClass;
};
// tally-semantics:end
