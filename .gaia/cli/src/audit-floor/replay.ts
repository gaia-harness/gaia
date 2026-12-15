/**
 * The no-model replay check. For each recorded re-run it asks the current
 * `planTier` what that run would review, from the run's tape, then names each
 * labelled finding the rule would not have reviewed in any run whose first
 * review raised it. A finding counts as reviewed when its run is full, or a
 * delta whose scoped review shows its line: each changed hunk widened to its
 * enclosing function or section, as the tape recorded it. The prose tier runs
 * no code review.
 */
import {z} from 'zod';
import {widenedPlan} from '../audit/tier.js';
import type {TierPlan} from '../audit/tier.js';
import {planReplayRun, replayEffects} from './tape.js';
import type {LineRange, RunTape} from './tape.js';

/** An earlier run's heads: the one its review read, and its last fix commit's. */
export type RunHeads = {head: string; lastFixHead?: string};

/**
 * The scope rules a tape is recorded under, each with the head it seeds a
 * re-run from: `driver` the head the earlier run's review read, as the driver
 * records it; the post-fix anchor the earlier run's last fix commit.
 */
export const scopeRuleSeeds = {
  driver: ({head}: RunHeads): string => head,
  'post-fix-anchor': ({head, lastFixHead}: RunHeads): string =>
    lastFixHead ?? head,
};

export type ScopeRule = keyof typeof scopeRuleSeeds;

export const scopeRules = Object.keys(scopeRuleSeeds) as ScopeRule[];

export const scopeRuleSchema = z.literal(scopeRules);

const floorLabels = ['real', 'not-real', 'out-of-scope'] as const;

/** Where a row's label came from; `disputed` rows await the maintainer. */
const labelStatuses = [
  'adjudicated',
  'agreed',
  'disputed',
  'maintainer',
] as const;

const labelRowSchema = z.object({
  file: z.string(),
  id: z.string(),
  label: z.literal(floorLabels),
  occurrences: z
    .array(
      z.object({
        line: z.number().int(),
        run: z.string(),
        severity: z.string(),
        /** The review step that raised it, as the run's records name it. */
        step: z.string(),
        summary: z.string().optional(),
      })
    )
    .min(1),
  pr: z.number().int().positive(),
  /** Whether the finding's severity fit, where the label settles it. */
  severityFit: z.literal(['agree', 'disputed', 'higher', 'lower']).optional(),
  status: z.literal(labelStatuses),
});

export type LabelRow = z.infer<typeof labelRowSchema>;

export const labelFileSchema = z.array(labelRowSchema);

export type ReplayedRun = {
  /** The lines a delta plan's scoped review shows, by path. */
  hunks?: Record<string, LineRange[]>;
  missing: string[];
  plan: TierPlan;
  run: string;
};

/**
 * The tier plan the current driver makes for one taped run under `rule`,
 * reading the machinery from the `machinery` checkout.
 */
export const replayRun = (
  tape: RunTape,
  rule: ScopeRule,
  machinery: string
): ReplayedRun => {
  const recorded = tape.rules[rule];
  const missing: string[] = [];

  if (recorded === undefined) {
    return {
      missing: [`no ${rule} tape`],
      plan: {reason: 'no tape', tier: 'full'},
      run: tape.run,
    };
  }

  const plan = planReplayRun(
    tape,
    replayEffects(recorded, {machinery, missing})
  );

  if (plan.tier !== 'delta') return {missing, plan, run: tape.run};

  // The tape holds the scope of the delta the recording planned; a plan from
  // another ancestor, or with a path it never diffed, has none to score.
  const {hunks} = recorded;
  const isSameAncestor = hunks?.ancestor === plan.ancestor;

  if (isSameAncestor && hunks.isWidened === true) {
    return {
      missing,
      plan: widenedPlan('the delta scope could not be read'),
      run: tape.run,
    };
  }

  const unscoped =
    isSameAncestor ?
      plan.paths.filter((file) => !Object.hasOwn(hunks.ranges, file))
    : plan.paths;

  return {
    hunks: hunks?.ranges,
    missing: [
      ...missing,
      ...unscoped.map(
        (file) => `hunks of ${file} since ${plan.ancestor.slice(0, 9)}`
      ),
    ],
    plan,
    run: tape.run,
  };
};

/**
 * The digest of every inline `bash -c` script the current tier plan runs
 * while replaying `tapes` under every rule, for comparison with the scripts
 * the tapes were recorded under.
 */
export const inlineScriptDigests = (
  tapes: readonly RunTape[],
  machinery: string
): string[] => {
  const scripts = new Set<string>();

  for (const tape of tapes) {
    for (const recorded of Object.values(tape.rules)) {
      planReplayRun(
        tape,
        replayEffects(recorded, {machinery, missing: [], scripts})
      );
    }
  }

  const digests = [...scripts];

  return digests.toSorted((first, second) => first.localeCompare(second));
};

/** Whether `replayed` reviews `line` of `file`. */
const isReviewed = (
  {hunks, plan}: ReplayedRun,
  {file, line}: {file: string; line: number}
): boolean =>
  plan.tier === 'full' ||
  (plan.tier === 'delta' &&
    plan.paths.includes(file) &&
    (hunks?.[file] ?? []).some(
      ([first, last]) => line >= first && line <= last
    ));

// The steps that run a run's first review: the default flow's and the
// specialist flow's. A fix review or prose check raises its findings whatever
// the rule, at lines of a later head. The tier also narrows the pull request
// review, which the replay does not model, so its rows go unscored too. A
// step the driver renames leaves its rows unscored, which the floor test
// reports.
const firstReviewSteps: ReadonlySet<string> = new Set([
  'first-review',
  'review',
]);

/**
 * A row the replay holds against a rule: every row a person or both labelers
 * called real, and every disputed row, since a disputed row may be real.
 */
export const isCounted = (row: LabelRow): boolean =>
  row.label === 'real' || row.status === 'disputed';

export type RuleScore = {
  /** Counted rows no run that raised them would have reviewed. */
  dropped: string[];
  /** Questions a tape could not answer; a non-empty list makes the score void. */
  missing: string[];
  runs: ReplayedRun[];
  /** Counted rows no first review raised, which the replay does not score. */
  unscored: string[];
  /** Counted rows a run that raised them had no tape for. */
  untaped: string[];
};

/**
 * Scores `rule` against the labelled rows over `tapes`. A taped script call
 * keeps its recorded answer even after the script changes. CI scores the
 * committed tapes without checking them against the current scripts, because
 * re-recording needs every audited head in one object store and a routine
 * script edit would otherwise fail CI with no fix there, so CI's answers lag
 * until the next local re-record; replay-cli.ts exits 1 when a taped script
 * has changed.
 */
export const scoreRule = (
  rule: ScopeRule,
  {
    machinery,
    rows,
    tapes,
  }: {machinery: string; rows: readonly LabelRow[]; tapes: readonly RunTape[]}
): RuleScore => {
  const runs = tapes.map((tape) => replayRun(tape, rule, machinery));
  const byRun = new Map(runs.map((replayed) => [replayed.run, replayed]));
  const dropped: string[] = [];
  const unscored: string[] = [];
  const untaped: string[] = [];

  for (const row of rows.filter(isCounted)) {
    const raised = row.occurrences.filter((occurrence) =>
      firstReviewSteps.has(occurrence.step)
    );

    const replayed = raised.flatMap((occurrence) => {
      const run = byRun.get(occurrence.run);

      return run === undefined ? [] : [{line: occurrence.line, run}];
    });

    if (raised.length === 0) {
      unscored.push(row.id);
    } else if (replayed.length < raised.length) {
      untaped.push(row.id);
    } else if (
      !replayed.some(({line, run}) => isReviewed(run, {file: row.file, line}))
    ) {
      dropped.push(row.id);
    }
  }

  return {
    dropped,
    missing: runs.flatMap((replayed) =>
      replayed.missing.map((question) => `${replayed.run}: ${question}`)
    ),
    runs,
    unscored,
    untaped,
  };
};
