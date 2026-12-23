/**
 * Replays a recorded re-run: asks the current `planTier` what that run would
 * review, from the run's tape and with no model call, and says what each review
 * the tier narrows would show.
 */
import {z} from 'zod';
import {widenedPlan} from '../audit/tier.js';
import type {TierPlan} from '../audit/tier.js';
import {planReplayRun, replayEffects} from './tape.js';
import type {LineRange, ReviewScopeTape, RunTape, Tape} from './tape.js';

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

/** The reviews a tier narrows, as the tape names their scopes. */
export type NarrowedReview = 'escalated' | 'prReview' | 'review';

export type ReplayedRun = {
  missing: string[];
  plan: TierPlan;
  run: string;
  /** What each review shows; one the tier does not run is absent. */
  shown: Partial<Record<NarrowedReview, 'everything' | ShownRanges>>;
};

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

// The plan stops on some failed commands, and an unrecorded one is answered as
// failed: the missing answer is then the thing to report, not the stop.
const planFromTape = (
  tape: RunTape,
  recorded: Tape,
  answers: Parameters<typeof replayEffects>[1]
): TierPlan => {
  try {
    return planReplayRun(tape, replayEffects(recorded, answers));
  } catch (error) {
    if (answers.missing.length === 0) throw error;

    return {reason: 'the tape is missing an answer', tier: 'full'};
  }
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

  const plan = planFromTape(tape, recorded, {machinery, missing});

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
      planFromTape(tape, recorded, {machinery, missing: [], scripts});
    }
  }

  const digests = [...scripts];

  return digests.toSorted((first, second) => first.localeCompare(second));
};
