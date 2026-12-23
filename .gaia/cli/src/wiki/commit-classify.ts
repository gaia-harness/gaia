/**
 * `gaia wiki commit-classify --since <sha> [--json]` handler.
 *
 * Walks every commit in `<since>..HEAD` and emits a deterministic
 * WORTHY/SKIP suggestion plus the rule that fired. Replaces the
 * subject-only first pass of `.claude/skills/gaia/references/wiki/sync.md`.
 *
 * This module is the WORTHY/SKIP contract. The sync playbook at
 * `.claude/skills/gaia/references/wiki/sync.md` takes its `suggestion` for each
 * commit, so the rule precedence below is the source of truth.
 *
 * Rule precedence (first match wins):
 *
 *   1. `Merge pull request`, `chore(release):`, `style:` : SKIP regardless,
 *      ahead of rule 2's breaking marker. Both categories are mechanical, so
 *      a `!` on them is meaningless or still plumbing.
 *   2. Body contains `BREAKING CHANGE` OR subject carries a `!` breaking
 *      marker on any type OR is `docs(decision[s]):` OR `chore(adr):`:
 *      WORTHY.
 *   3. Touches `wiki/decisions/`, `wiki/concepts/`, `wiki/flows/`,
 *      `wiki/dependencies/`, or `wiki/entities/` : WORTHY.
 *   4. Touches a flow path from the frontend package descriptor's `wiki` block
 *      (middleware, routes, i18n, sessions) : WORTHY (flows-relevant).
 *   5. `chore(deps):`, `chore(cli):`, `wiki:`, `ci:`, `build:` : SKIP unless
 *      body mentions `architecture` or trade-off / invariant / gotcha
 *      keywords.
 *   6. `feat:` / `fix:` / `perf:` / `refactor:` / `debt:` / `revert:` touching
 *      a configured source-bearing non-test path: WORTHY.
 *   7. Those same types touching only test files OR only configured inventory
 *      paths without body decision keywords: SKIP (the tree is the inventory).
 *   8. `chore:`, `docs:`, `test:` (without earlier override): SKIP, except a
 *      `chore:` whose body mentions `architecture` is WORTHY.
 *   9. Anything else: WORTHY (false positive better than false negative).
 *
 * Every type match reads a parsed conventional-commit header from
 * `util/conventional-commit.ts`, so a scoped or breaking-marked subject
 * reaches the same rule as its bare equivalent: `fix:` and `fix(hooks):` are
 * both rule 6; the `!` forms stop at rule 2. Rules keyed on a specific scope
 * (`chore(deps):`, `docs(decision):`) live in earlier groups than their
 * generic counterparts, so they still win.
 *
 * Rules 6/7's path vocabulary is configurable per repo
 * (`util/../wiki/classify-paths.ts`); hardcoded `app/**` literals were
 * unreachable in any repo whose source lives elsewhere.
 *
 * The emitted `health` block reports what share of commits reached a fail-open
 * default rather than a discriminating rule. That is the signal for the rule
 * table having gone inert: individual fail-open commits are fine and expected,
 * but a run where most commits land there looks healthy per-commit while the
 * deterministic first pass has silently stopped filtering.
 *
 * Known edge of that metric: it only sees a rule dying INTO a fail-open
 * default. A rule that dies into another discriminating rule is invisible to
 * it, e.g. renaming the `chore(deps):` convention would strand rule 5 while
 * those commits landed on rule 8's `chore` arm, keeping the deferral rate at
 * zero. Catching that needs a per-rule histogram against a persisted
 * cross-sync baseline, which is more machinery than the observed failures
 * justify.
 */
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {takeValue} from '../util/argv.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {readClassifyPaths} from './classify-paths.js';
import type {ClassifyPaths} from './classify-paths.js';
import {classify} from './commit-classify-rules.js';
import type {
  ClassifyDecision,
  CommitSuggestion,
} from './commit-classify-rules.js';
import {commitDetails} from './util/git.js';
import type {CommitDetail} from './util/git.js';
import {resumePoints} from './util/resume-points.js';

const HELP_TEXT = `Usage: gaia wiki commit-classify --since <sha> [--json]

  Emit a deterministic WORTHY/SKIP suggestion for every commit in
  <sha>..HEAD, every commit after its ancestors. Without --json, prints a
  tabular summary. In the JSON, a commit's resume_sha is the <sha> that makes
  a later run list exactly the commits after it, or null when the walk finds
  no safe one.
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

export type CommitClassification = {
  commits: ClassifiedCommit[];
  health: ClassificationHealth;
};

type ClassificationHealth = {
  /** `deferred / evaluated`, or 0 when nothing was evaluated. */
  deferral_rate: number;
  /** Commits whose decision came from a fail-open default. */
  deferred: number;
  /** Commits classified. */
  evaluated: number;
  /** True when the sample is large enough AND the deferral rate exceeds the threshold. */
  inert: boolean;
  threshold: number;
  /** Reported alongside the deferral rate so a high WORTHY share stays visible even when the rules are discriminating. */
  worthy_rate: number;
};

type ClassifiedCommit = {
  body: string;
  deletions: number;
  files_changed: number;
  insertions: number;
  /** The `--since` that lists exactly the commits after this one; null when `resumePoints` finds none. */
  resume_sha: null | string;
  sha: string;
  subject: string;
  suggestion: CommitSuggestion;
  suggestion_reason: string;
};

type FlagParseFailure = {
  message: string;
  ok: false;
};

type FlagParseSuccess = {
  flags: {json: boolean; since: string};
  ok: true;
};

const parseFlags = (
  argv: readonly string[]
): FlagParseFailure | FlagParseSuccess => {
  let since: string | undefined;
  let json = false;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];

    if (token === '--since') {
      const taken = takeValue(argv, index + 1, '--since');

      if (!taken.ok) return taken;
      since = taken.value;
      index += 1;
    } else if (token === '--json') {
      json = true;
    } else {
      return {message: `unknown flag: ${token}`, ok: false};
    }
  }

  if (since === undefined) {
    return {message: '--since <sha> is required', ok: false};
  }

  return {flags: {json, since}, ok: true};
};

// Below this many commits a single unusual batch dominates the rate, so the
// detector stays silent rather than crying wolf over a legitimately odd window.
const HEALTH_MIN_SAMPLE = 20;

// Above this share of fail-open defaults the table has stopped discriminating.
//
// Calibrated against both observed inert cases and the healthy state, not
// picked round: the type rules matching only unscoped subjects put 68% of
// commits on rule 9, and the path vocabulary matching nothing in this repo put
// 55% on rule 7's tail. A threshold of 0.6 would have caught the first and
// missed the second. Against a measured healthy rate of 12% on the same
// history, 0.4 separates cleanly from normal while catching both.
const HEALTH_DEFERRAL_THRESHOLD = 0.4;

const computeHealth = (
  decisions: readonly ClassifyDecision[]
): ClassificationHealth => {
  const evaluated = decisions.length;
  const deferred = decisions.filter((decision) => decision.deferred).length;
  const worthy = decisions.filter(
    (decision) => decision.suggestion === 'WORTHY'
  ).length;
  const deferralRate = evaluated === 0 ? 0 : deferred / evaluated;

  return {
    deferral_rate: deferralRate,
    deferred,
    evaluated,
    inert:
      evaluated >= HEALTH_MIN_SAMPLE &&
      deferralRate > HEALTH_DEFERRAL_THRESHOLD,
    threshold: HEALTH_DEFERRAL_THRESHOLD,
    worthy_rate: evaluated === 0 ? 0 : worthy / evaluated,
  };
};

const asPercent = (rate: number): string => `${Math.round(rate * 100)}%`;

// Written to stderr in both output modes: `--json` callers keep a clean stdout
// payload, and the warning still reaches whoever is running the sync.
const warnIfInert = (health: ClassificationHealth): void => {
  if (!health.inert) return;

  process.stderr.write(
    `commit-classify: ${health.deferred} of ${health.evaluated} commits (${asPercent(health.deferral_rate)}) reached a fail-open default, ` +
      `above the ${asPercent(health.threshold)} threshold. The rule table has likely stopped matching the subjects this repo writes; ` +
      'the first pass is not filtering and the sync will deep-read nearly the whole range.\n'
  );
};

const printHuman = (classification: CommitClassification): void => {
  if (classification.commits.length === 0) {
    process.stdout.write('No commits to classify.\n');

    return;
  }

  const lines = [`Classified ${classification.commits.length} commit(s):`, ''];

  for (const commit of classification.commits) {
    lines.push(
      `  ${commit.sha.slice(0, 7)}  ${commit.suggestion.padEnd(7)}  ${commit.subject}`,
      `            reason: ${commit.suggestion_reason}`,
      `            ${commit.files_changed} files, +${commit.insertions} -${commit.deletions}`
    );
  }

  const {health} = classification;
  lines.push(
    '',
    `WORTHY ${asPercent(health.worthy_rate)}, fail-open defaults ${health.deferred}/${health.evaluated} (${asPercent(health.deferral_rate)})`
  );
  process.stdout.write(`${lines.join('\n')}\n`);
};

type RunOptions = {
  cwd?: string;
};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const first = argv[0];

  if (first === undefined || HELP_TOKENS.has(first)) {
    process.stdout.write(HELP_TEXT);

    return first === undefined ? EXIT_CODES.UNKNOWN_SUBCOMMAND : EXIT_CODES.OK;
  }

  const parsed = parseFlags(argv);

  if (!parsed.ok) {
    structuredError({
      code: 'invalid_arguments',
      message: parsed.message,
      subcommand: 'wiki commit-classify',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  let repoRoot: string;

  try {
    repoRoot = resolveRepoRoot(options.cwd ?? process.cwd());
  } catch {
    structuredError({
      code: 'not_a_git_repo',
      message: 'gaia wiki commit-classify must run inside a git repository',
      subcommand: 'wiki commit-classify',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  let details: CommitDetail[];
  let resumeShas: Map<string, null | string>;

  try {
    details = commitDetails(parsed.flags.since, repoRoot);
    resumeShas = resumePoints(parsed.flags.since, repoRoot);
  } catch (error) {
    structuredError({
      code: 'git_failed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'wiki commit-classify',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  let paths: ClassifyPaths;

  try {
    paths = readClassifyPaths(repoRoot);
  } catch (error) {
    structuredError({
      code: 'gaia_packages',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'wiki commit-classify',
    });

    return EXIT_CODES.CONFIG_INVALID;
  }
  // Paired rather than two index-correlated arrays. `deferred` is an internal
  // health input, so it stays off the published `ClassifiedCommit` shape.
  const classified = details.map((detail) => ({
    decision: classify(detail, paths),
    detail,
  }));

  const classification: CommitClassification = {
    commits: classified.map(({decision, detail}) => ({
      body: detail.body,
      deletions: detail.deletions,
      files_changed: detail.files_changed,
      insertions: detail.insertions,
      resume_sha: resumeShas.get(detail.sha) ?? null,
      sha: detail.sha,
      subject: detail.subject,
      suggestion: decision.suggestion,
      suggestion_reason: decision.reason,
    })),
    health: computeHealth(classified.map(({decision}) => decision)),
  };

  warnIfInert(classification.health);

  if (parsed.flags.json) {
    process.stdout.write(`${JSON.stringify(classification)}\n`);
  } else {
    printHuman(classification);
  }

  return EXIT_CODES.OK;
};
