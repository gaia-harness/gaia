/**
 * The no-model replay check. For each recorded re-run it asks the current
 * `planTier` what that run would review, from the run's tape, then names each
 * labelled finding the rule would not have reviewed in any run whose first,
 * escalated or pull request review raised it. A finding counts as reviewed when
 * the review that raised it reads the whole branch, when that review is
 * narrowed but shows its line (each changed hunk widened to its enclosing
 * function or section, as the tape recorded it), or when it repeats a finding
 * the earlier run hands on, which a narrowed first or escalated review is given
 * to re-check whatever its hunks show. The prose tier runs none of these
 * reviews.
 */
import {z} from 'zod';
import {PR_BODY_FILE} from '../audit/state.js';
import {widenedPlan} from '../audit/tier.js';
import type {TierPlan} from '../audit/tier.js';
import {planReplayRun, replayEffects} from './tape.js';
import type {LineRange, ReviewScopeTape, RunTape} from './tape.js';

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
        /**
         * The finding of an earlier run that this one repeats, by its
         * standing-finding id: the same defect, judged by both texts, never by
         * place alone, since one line can hold two defects.
         */
        handedOn: z.string().optional(),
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
  missing: string[];
  plan: TierPlan;
  run: string;
  /** What each review shows; one the tier does not run is absent. */
  shown: Partial<Record<NarrowedReview, 'everything' | ShownRanges>>;
};

/** The reviews a tier narrows, as the tape names their scopes. */
type NarrowedReview = 'escalated' | 'prReview' | 'review';

type ShownRanges = Record<string, LineRange[]>;

const EVERYTHING_SHOWN: ReplayedRun['shown'] = {
  escalated: 'everything',
  prReview: 'everything',
  review: 'everything',
};

/**
 * What a review narrowed to the changes since `from` shows, by the tape. Adds
 * the question it leaves open to `missing` when the tape holds no such scope.
 */
const readScope = (
  scope: ReviewScopeTape | undefined,
  {from, missing, name}: {from: string; missing: string[]; name: string}
): 'everything' | ShownRanges => {
  let shown: 'everything' | ShownRanges = {};

  if (scope?.from !== from) {
    missing.push(`the ${name} scope since ${from.slice(0, 9)}`);
  } else if (scope.isWidened === true) {
    shown = 'everything';
  } else {
    shown = scope.ranges;
  }

  return shown;
};

/**
 * The tier plan the current driver makes for one taped run under `rule`,
 * reading the machinery from the `machinery` checkout, and what each review
 * of that run would show under it.
 */
export const replayRun = (
  tape: RunTape,
  rule: ScopeRule,
  machinery: string
): ReplayedRun => {
  const recorded = tape.rules[rule];
  const missing: string[] = [];
  const {isEscalated, prReviewHead, run} = tape;

  if (recorded === undefined) {
    return {
      missing: [`no ${rule} tape`],
      plan: {reason: 'no tape', tier: 'full'},
      run,
      shown: EVERYTHING_SHOWN,
    };
  }

  const plan = planReplayRun(
    tape,
    replayEffects(recorded, {machinery, missing})
  );

  if (plan.tier === 'full') {
    return {missing, plan, run, shown: EVERYTHING_SHOWN};
  }

  if (plan.tier === 'prose') return {missing, plan, run, shown: {}};

  const {scopes} = recorded;
  const {ancestor, isSpecialistSeed, paths, prReviewedHead} = plan;
  const review = readScope(scopes?.review, {
    from: ancestor,
    missing,
    name: 'first review',
  });

  if (review === 'everything') {
    return {
      missing,
      plan: widenedPlan('the delta scope could not be read'),
      run,
      shown: EVERYTHING_SHOWN,
    };
  }

  // The tape holds the scope of the paths the recording planned; a path only
  // today's plan covers was never diffed.
  if (scopes?.review.from === ancestor) {
    missing.push(
      ...paths
        .filter((file) => !Object.hasOwn(review, file))
        .map((file) => `hunks of ${file} since ${ancestor.slice(0, 9)}`)
    );
  }

  const escalated =
    isEscalated && isSpecialistSeed ?
      readScope(scopes?.escalated, {
        from: ancestor,
        missing,
        name: 'escalated review',
      })
    : 'everything';
  // Widening either review replaces the run's plan, and its pull request
  // review then covers everything, as it does with no earlier one to start from.
  const isWidenedLater = isEscalated && escalated === 'everything';
  const prReview =
    (
      prReviewHead === undefined ||
      prReviewedHead === undefined ||
      isWidenedLater
    ) ?
      'everything'
    : readScope(scopes?.prReview, {
        from: prReviewedHead,
        missing,
        name: 'pull request review',
      });
  const planned = new Set(paths);
  const plannedOnly = (
    scope: Record<string, LineRange[]>
  ): Record<string, LineRange[]> =>
    Object.fromEntries(
      Object.entries(scope).filter(([file]) => planned.has(file))
    );

  return {
    missing,
    plan,
    run,
    shown: {
      escalated:
        escalated === 'everything' ? escalated : plannedOnly(escalated),
      prReview,
      review: plannedOnly(review),
    },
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

type Occurrence = LabelRow['occurrences'][number];

/** Whether `review` shows a finding at `line` of `file` under the replayed plan. */
const isShown = (
  {shown}: ReplayedRun,
  review: NarrowedReview,
  {file, line}: {file: string; line: number}
): boolean => {
  const scope = shown[review];

  if (scope === undefined) return false;

  // The pull request review's bundle always holds the whole body.
  if (
    scope === 'everything' ||
    (review === 'prReview' && file === PR_BODY_FILE)
  ) {
    return true;
  }

  return (scope[file] ?? []).some(
    ([first, last]) => line >= first && line <= last
  );
};

/**
 * Whether the replayed plan hands `review` the finding `handedOn` names: the
 * driver gives a narrowed first or escalated review every finding its seed left
 * standing except those on the pull request body, which only the pull request
 * review is handed and `isShown` already counts.
 */
const isHandedOn = (
  {plan}: ReplayedRun,
  review: NarrowedReview,
  {handedOn}: Occurrence
): boolean =>
  handedOn !== undefined &&
  review !== 'prReview' &&
  plan.tier === 'delta' &&
  plan.priorFindings.some(
    ({file, id}) => id === handedOn && file !== PR_BODY_FILE
  );

const PR_REVIEW_STEP = /^pr-review(?:-\d+)?$/;

/**
 * Which narrowed review a run's `step` is. A default run's first review is its
 * own step, so `review` is the specialist flow's: the first one of a
 * specialist run, the second one of a default run that escalated. Undefined
 * for a fix review or prose check, which raises its findings whatever the
 * rule, at lines of a later head. A step the driver renames is undefined too
 * and leaves its rows unscored, which the floor test reports.
 */
const reviewOfStep = (
  step: string,
  isEscalated: boolean
): NarrowedReview | undefined => {
  if (step === 'first-review') return 'review';
  if (step === 'review') return isEscalated ? 'escalated' : 'review';

  return PR_REVIEW_STEP.test(step) ? 'prReview' : undefined;
};

/**
 * A row the replay holds against a rule: every row a person or both labelers
 * called real, and every disputed row, since a disputed row may be real.
 */
export const isCounted = (row: LabelRow): boolean =>
  row.label === 'real' || row.status === 'disputed';

export type RuleScore = {
  /** Counted rows no run that raised them would have reviewed. */
  dropped: string[];
  /**
   * Counted rows reviewed only because the plan hands on the finding they
   * repeat: no review that raised them shows their line.
   */
  handedOn: string[];
  /** Questions a tape could not answer; a non-empty list makes the score void. */
  missing: string[];
  runs: ReplayedRun[];
  /** Counted rows no review the tier narrows raised, which the replay does not score. */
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
  const byRun = new Map(
    tapes.map((tape, index) => [
      tape.run,
      {isEscalated: tape.isEscalated, replayed: runs[index]},
    ])
  );
  const dropped: string[] = [];
  const handedOn: string[] = [];
  const unscored: string[] = [];
  const untaped: string[] = [];

  for (const row of rows.filter(isCounted)) {
    const raised = row.occurrences.filter(
      ({step}) => reviewOfStep(step, false) !== undefined
    );
    const verdicts = raised.flatMap((occurrence) => {
      const {isEscalated = false, replayed} = byRun.get(occurrence.run) ?? {};
      const review = reviewOfStep(occurrence.step, isEscalated);

      return replayed === undefined || review === undefined ?
          []
        : [
            {
              isHandedOn: isHandedOn(replayed, review, occurrence),
              isShown: isShown(replayed, review, {
                file: row.file,
                line: occurrence.line,
              }),
            },
          ];
    });

    if (raised.length === 0) {
      unscored.push(row.id);
    } else if (verdicts.length < raised.length) {
      untaped.push(row.id);
    } else if (!verdicts.some((verdict) => verdict.isShown)) {
      (verdicts.some((verdict) => verdict.isHandedOn) ? handedOn : dropped
      ).push(row.id);
    }
  }

  return {
    dropped,
    handedOn,
    missing: runs.flatMap((replayed) =>
      replayed.missing.map((question) => `${replayed.run}: ${question}`)
    ),
    runs,
    unscored,
    untaped,
  };
};
