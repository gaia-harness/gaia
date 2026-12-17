/**
 * Rule table for `gaia wiki commit-classify`: classifies one commit as
 * WORTHY or SKIP. The rule precedence is documented in `commit-classify.ts`.
 */
import {
  isCommitType,
  parseConventionalCommitHeader,
} from '../util/conventional-commit.js';
import type {
  CommitType,
  ConventionalCommitHeader,
} from '../util/conventional-commit.js';
import type {ClassifyPaths} from './classify-paths.js';
import type {CommitDetail} from './util/git.js';

export type CommitSuggestion = 'SKIP' | 'WORTHY';

const ARCH_BODY_PATTERN =
  /BREAKING CHANGE|architecture|trade-?off|invariant|gotcha|workaround|decision/iu;

const WIKI_HEAVY_DOMAINS = [
  'wiki/decisions/',
  'wiki/concepts/',
  'wiki/flows/',
  'wiki/dependencies/',
  'wiki/entities/',
];

const touchesAny = (
  files: readonly string[],
  prefixes: readonly string[]
): boolean =>
  files.some((file) => prefixes.some((prefix) => file.startsWith(prefix)));

const isTestFile = (file: string, paths: ClassifyPaths): boolean =>
  file.includes('.test.') ||
  paths.testPaths.some((prefix) => file.startsWith(prefix));

const touchesSourceNonTest = (
  files: readonly string[],
  paths: ClassifyPaths
): boolean =>
  files.some(
    (file) =>
      paths.sourcePaths.some((prefix) => file.startsWith(prefix)) &&
      !isTestFile(file, paths)
  );

const touchesOnlyTests = (
  files: readonly string[],
  paths: ClassifyPaths
): boolean =>
  files.length > 0 && files.every((file) => isTestFile(file, paths));

export type ClassifyDecision = {
  /**
   * Set only on the fail-open defaults: the rule table could not discriminate
   * this commit. Feeds the health signal; every rule that actually matched
   * leaves it unset.
   */
  deferred?: boolean;
  reason: string;
  suggestion: CommitSuggestion;
};

// Matches a header by type, and by scope when one is named. Every rule below
// goes through this rather than reaching into `header` directly, so a new
// rule cannot reintroduce a bare-prefix test that silently never fires:
// testing `subject.startsWith('fix:')` matches only the unscoped form, and on
// a repo that writes scoped subjects that rule is unreachable.
const matchesPrefix = (
  header: ConventionalCommitHeader | undefined,
  type: string,
  scope?: string
): boolean =>
  header?.type === type && (scope === undefined || header.scope === scope);

/**
 * Which types rules 6/7 discriminate by path. `debt` and `perf` are `true`:
 * both are ordinary source changes and earn the same path-based treatment as
 * `fix`, not a blanket skip.
 *
 * A `Record<CommitType, boolean>` rather than a `string[]` for the same reason
 * the release and changelog tables are keyed that way: adding a type to the
 * vocabulary must not be able to slip past this table and land on the rule-9
 * fail-open, which is precisely how `debt` went years without a rule.
 */
const PATH_DISCRIMINATED_TYPES: Record<CommitType, boolean> = {
  build: false,
  chore: false,
  ci: false,
  debt: true,
  docs: false,
  feat: true,
  fix: true,
  perf: true,
  refactor: true,
  revert: true,
  style: false,
  test: false,
  wiki: false,
};

// Rule 1: hard-skip prefixes, regardless of anything else.
const classifyHardSkip = (
  commit: CommitDetail,
  header: ConventionalCommitHeader | undefined
): ClassifyDecision | undefined => {
  if (commit.subject.startsWith('Merge pull request')) {
    return {reason: 'merge commit', suggestion: 'SKIP'};
  }

  if (matchesPrefix(header, 'chore', 'release')) {
    return {reason: 'chore(release): release plumbing', suggestion: 'SKIP'};
  }

  if (matchesPrefix(header, 'style')) {
    return {reason: 'style: formatting only', suggestion: 'SKIP'};
  }

  return undefined;
};

// Rule 2: strong WORTHY signals.
const classifyStrongWorthy = (
  commit: CommitDetail,
  header: ConventionalCommitHeader | undefined
): ClassifyDecision | undefined => {
  const {body} = commit;

  // `!` is a breaking marker on ANY type, matching Conventional Commits and
  // the release bump's reading of the same grammar. Scoping this to `feat`
  // would let `chore(cli)!:` reach rule 5 and SKIP a breaking change: the
  // bare-prefix rules used to fail open on the `!`, and once every rule
  // matches breaking-agnostically that accident is no longer there to help.
  if (header?.breaking || body.includes('BREAKING CHANGE')) {
    return {reason: 'breaking change signal', suggestion: 'WORTHY'};
  }

  // Both spellings: this repo writes `docs(decisions):`, and the singular is
  // the older convention. Matching only one lets the generic `docs:` rule in
  // rule 8 swallow a real ADR as prose-only.
  if (
    matchesPrefix(header, 'docs', 'decision') ||
    matchesPrefix(header, 'docs', 'decisions') ||
    matchesPrefix(header, 'chore', 'adr')
  ) {
    return {reason: 'explicit ADR signal', suggestion: 'WORTHY'};
  }

  return undefined;
};

// Rules 3/4: touches a wiki-heavy domain or a flows-relevant app path.
const classifyTouchedDomains = (
  commit: CommitDetail,
  paths: ClassifyPaths
): ClassifyDecision | undefined => {
  const {files} = commit;

  if (touchesAny(files, WIKI_HEAVY_DOMAINS)) {
    return {reason: 'touches wiki-heavy domain', suggestion: 'WORTHY'};
  }

  if (touchesAny(files, paths.flowPaths)) {
    return {reason: 'touches flows-relevant path', suggestion: 'WORTHY'};
  }

  return undefined;
};

// Rule 5: architecture-suppressible tooling prefixes. `ci:` and `build:` are
// plumbing of the same character as `chore(cli):`, so they skip the routine
// runs and keep the ones whose body records a decision.
const classifyArchSuppressibleChore = (
  commit: CommitDetail,
  header: ConventionalCommitHeader | undefined
): ClassifyDecision | undefined => {
  const {body} = commit;
  const suppressible = (label: string, skipReason: string): ClassifyDecision =>
    ARCH_BODY_PATTERN.test(body) ?
      {
        reason: `${label}: body mentions architecture / decision`,
        suggestion: 'WORTHY',
      }
    : {reason: skipReason, suggestion: 'SKIP'};

  if (matchesPrefix(header, 'chore', 'deps')) {
    return suppressible('chore(deps)', 'chore(deps): version bump only');
  }

  if (matchesPrefix(header, 'chore', 'cli')) {
    return suppressible('chore(cli)', 'chore(cli): tooling-internal');
  }

  if (matchesPrefix(header, 'wiki')) {
    return suppressible('wiki', 'wiki: self-referential');
  }

  if (matchesPrefix(header, 'ci')) {
    return suppressible('ci', 'ci: CI plumbing');
  }

  if (matchesPrefix(header, 'build')) {
    return suppressible('build', 'build: bundling / build plumbing');
  }

  return undefined;
};

// Rules 6/7: feat/fix/perf/refactor/debt touching a source-bearing non-test path →
// WORTHY; tests-only or inventory-only without decision keywords → SKIP.
// Every predicate reads the repo's configured path vocabulary rather than
// `app/**` literals, which no repo outside the React template ever matches.
const classifyFeatureCommit = (
  commit: CommitDetail,
  header: ConventionalCommitHeader | undefined,
  paths: ClassifyPaths
): ClassifyDecision | undefined => {
  const {body, files} = commit;

  if (
    header === undefined ||
    !isCommitType(header.type) ||
    !PATH_DISCRIMINATED_TYPES[header.type]
  ) {
    return undefined;
  }

  if (touchesOnlyTests(files, paths)) {
    return {
      reason: 'feat/fix/perf/refactor/debt: tests-only',
      suggestion: 'SKIP',
    };
  }

  const onlyInventory =
    files.length > 0 &&
    files.every((file) =>
      paths.inventoryPaths.some((inventoryPrefix) =>
        file.startsWith(inventoryPrefix)
      )
    );

  if (onlyInventory && !ARCH_BODY_PATTERN.test(body)) {
    return {
      reason:
        'feat/fix/perf/refactor/debt: only inventory paths (the tree is the inventory)',
      suggestion: 'SKIP',
    };
  }

  if (touchesSourceNonTest(files, paths)) {
    return {
      reason: 'feat/fix/perf/refactor/debt: source-bearing path (non-test)',
      suggestion: 'WORTHY',
    };
  }

  // Rule 7's fail-open tail. Unlike rule 9 this carries a specific-sounding
  // reason, which is exactly why it has to count toward the health signal:
  // when the path vocabulary does not match the repo, every source commit
  // lands here and each one looks individually plausible.
  return {
    deferred: true,
    reason: 'feat/fix/perf/refactor/debt: defer to human review',
    suggestion: 'WORTHY',
  };
};

// Rules 8/9: catch-all chore / docs / test prefixes, else default to WORTHY
// (a false positive is cheaper than a false negative here).
const classifyCatchAll = (
  commit: CommitDetail,
  header: ConventionalCommitHeader | undefined
): ClassifyDecision => {
  const {body} = commit;

  if (matchesPrefix(header, 'chore')) {
    return ARCH_BODY_PATTERN.test(body) ?
        {reason: 'chore: body mentions architecture', suggestion: 'WORTHY'}
      : {reason: 'chore: generic chore', suggestion: 'SKIP'};
  }

  // Deliberately unconditional, unlike the `chore` arm above and rule 5: a
  // docs commit that genuinely records a decision is `docs(decision[s]):` and
  // rule 2 already claimed it. Extending the architecture-body escape here
  // would mostly re-promote changelog and prose cleanups that happen to quote
  // a keyword, which is the expensive false positive this pass exists to
  // avoid rather than a decision worth deep-reading.
  if (matchesPrefix(header, 'docs')) {
    return {reason: 'docs: prose-only', suggestion: 'SKIP'};
  }

  if (matchesPrefix(header, 'test')) {
    return {reason: 'test: test-only change', suggestion: 'SKIP'};
  }

  // Rule 9, the fail-open default. Failing open on one unrecognized commit is
  // right; every commit landing here means the table has stopped matching, and
  // that is what the health signal counts.
  return {
    deferred: true,
    reason: 'no matching prefix, defer to human review',
    suggestion: 'WORTHY',
  };
};

export const classify = (
  commit: CommitDetail,
  paths: ClassifyPaths
): ClassifyDecision => {
  const header = parseConventionalCommitHeader(commit.subject);

  return (
    classifyHardSkip(commit, header) ??
    classifyStrongWorthy(commit, header) ??
    classifyTouchedDomains(commit, paths) ??
    classifyArchSuppressibleChore(commit, header) ??
    classifyFeatureCommit(commit, header, paths) ??
    classifyCatchAll(commit, header)
  );
};
