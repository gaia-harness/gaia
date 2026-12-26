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
import {replayRun} from './replay.js';
import type {NarrowedReview, ReplayedRun, ScopeRule} from './replay.js';
import type {RunTape} from './tape.js';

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

type Occurrence = LabelRow['occurrences'][number];

/** Whether `review` shows a finding at `line` of `file` under the replayed plan. */
const isShown = (
  {plan, shown}: ReplayedRun,
  review: RaisingReview,
  {file, line}: {file: string; line: number}
): boolean => {
  if (plan.tier === 'prose') return false;

  const scope = review === 'whole' ? 'everything' : shown[review];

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
  review: RaisingReview,
  {handedOn}: Occurrence
): boolean =>
  handedOn !== undefined &&
  review !== 'prReview' &&
  review !== 'whole' &&
  plan.tier === 'delta' &&
  plan.priorFindings.some(
    ({file, id}) => id === handedOn && file !== PR_BODY_FILE
  );

// A call made again runs under its step's name with `-rerun` added.
const PR_REVIEW_STEP = /^pr-review(?:-\d+)?(?:-rerun)?$/;
// The second pull request review of a narrow rerun, which reads the whole pull
// request.
const WHOLE_PR_REVIEW_STEP = /^pr-review-whole(?:-\d+)?(?:-rerun)?$/;

type RaisingReview = 'whole' | NarrowedReview;

/**
 * Which review a run's `step` is: one the tier narrows, or `whole`. A default
 * run's first review is its own step, so `review` is the specialist flow's:
 * the first one of a specialist run, the second one of a default run that
 * escalated. Undefined for a fix review or prose check, which raises its findings whatever the
 * rule, at lines of a later head. A step the driver renames is undefined too
 * and leaves its rows unscored, which the floor test reports.
 */
const reviewOfStep = (
  step: string,
  isEscalated: boolean
): RaisingReview | undefined => {
  if (step === 'first-review') return 'review';
  if (step === 'review') return isEscalated ? 'escalated' : 'review';
  if (WHOLE_PR_REVIEW_STEP.test(step)) return 'whole';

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
  /**
   * Counted rows no first, escalated or pull request review raised, which the
   * replay does not score.
   */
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
