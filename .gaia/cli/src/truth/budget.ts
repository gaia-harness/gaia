/**
 * The run's dollar limits. Every call reserves what it may spend before it
 * starts, and `claude --max-budget-usd` stops it there. Claude Code checks that
 * after each response, so a call can pass its reservation by its last response.
 */
import type {Stop} from './progress.js';
import type {Measured, Spend} from './run-store.js';

/** The share of the cap finding may spend; the rest settles what it found and, in a sweep, lands the fixes. */
const FINDING_SHARE = 0.75;

/** The share finding, re-judging and confirming may spend together. */
const SETTLING_SHARE = 0.85;

/** Batches before a stage's measured rate replaces its assumed one. */
const BATCHES_PER_PROJECTION = 10;

// Until a stage has had a call answered, a low cost may only be a call
// that failed early. A call that meets this limit fails and is retried once at
// the next reservation.
const FIRST_RESERVE_USD = 3;

// A batch's cost varies with how far its claims lead, so a call may spend
// twice the dearest so far.
const RESERVE_MULTIPLE = 2;

const SMALLEST_RESERVE_USD = 0.5;

export type StageProgress = {
  batchesDone: number;
  doneUnits: number;
  id: string;
  /** The units and dollars of the calls whose cost is known. */
  measured: Measured;
  /** Dollars per unit on past runs, until this run has measured its own. */
  priorRate: number;
  totalUnits: number;
};

type AdmitRequest = {
  answeredStages: ReadonlySet<string>;
  highestByStage: Readonly<Record<string, number>>;
  limitUsd: number;
  reservedUsd: number;
  spentUsd: number;
  stage: string;
};

export const cents = (value: number): number => Number(value.toFixed(2));

/** Where finding stops under a run's cap. */
export const findingStop = (capUsd: number): number =>
  cents(capUsd * FINDING_SHARE);

/** Where re-judging and confirming stop under a run's cap. */
export const settlingStop = (capUsd: number): number =>
  cents(capUsd * SETTLING_SHARE);

/** Whether the next call fits under the limit, and the most it may spend. */
export const admitCall = ({
  answeredStages,
  highestByStage,
  limitUsd,
  reservedUsd,
  spentUsd,
  stage,
}: AdmitRequest): {isAdmitted: boolean; reserveUsd: number} => {
  const reserveUsd = cents(
    Math.max(
      answeredStages.has(stage) ? SMALLEST_RESERVE_USD : FIRST_RESERVE_USD,
      (highestByStage[stage] ?? 0) * RESERVE_MULTIPLE
    )
  );

  return {
    isAdmitted: spentUsd + reservedUsd + reserveUsd <= limitUsd,
    reserveUsd,
  };
};

/** Each stage with what the run has done and paid for of it. */
export const stageProgress = (
  stages: readonly Pick<StageProgress, 'id' | 'priorRate' | 'totalUnits'>[],
  {batchesByStage, measuredByStage, unitsByStage}: Spend
): StageProgress[] =>
  stages.map((stage) => ({
    ...stage,
    batchesDone: batchesByStage[stage.id] ?? 0,
    doneUnits: unitsByStage[stage.id] ?? 0,
    measured: measuredByStage[stage.id] ?? {units: 0, usd: 0},
  }));

/** What finding will have cost once every stage is done. */
export const projectFinding = ({
  spentUsd,
  stages,
}: {
  spentUsd: number;
  stages: readonly StageProgress[];
}): number => {
  const isMeasuredStage = (stage: StageProgress): boolean =>
    stage.batchesDone >= BATCHES_PER_PROJECTION && stage.measured.units > 0;
  const left = stages.reduce((sum, stage) => {
    const rate =
      isMeasuredStage(stage) ?
        stage.measured.usd / stage.measured.units
      : stage.priorRate;

    return sum + Math.max(0, stage.totalUnits - stage.doneUnits) * rate;
  }, 0);

  return cents(spentUsd + left);
};

/**
 * `projectFinding` for a run under way, counting as spent only what these stages
 * cost: other stages and hand charges are not finding.
 */
const projectRunFinding = (
  stages: Parameters<typeof stageProgress>[0],
  spend: Spend
): number =>
  projectFinding({
    spentUsd: stages.reduce(
      (sum, {id}) => sum + (spend.usdByStage[id] ?? 0),
      0
    ),
    stages: stageProgress(stages, spend),
  });

/** Stops a run whose finding would cost more than its limit. */
export const projectionStop = (
  {
    isPastProjection,
    limitUsd,
    stages,
  }: {
    isPastProjection: boolean;
    limitUsd: number;
    stages: () => Parameters<typeof stageProgress>[0];
  },
  spend: Spend
): Stop | undefined => {
  if (isPastProjection) return undefined;

  // Asked before every call, so a run started again does not get past a stop
  // without the flag.
  // Settling and hand charges stay out: counted here, they would stop a resumed
  // run short of the settling its own limit still has room for. Admission counts
  // them, and its `budget` stop goes on to settling.
  const projectedUsd = projectRunFinding(stages(), spend);

  return projectedUsd > limitUsd ?
      {
        detail: `finding would cost $${projectedUsd}, past the $${limitUsd} limit`,
        reason: 'projection',
      }
    : undefined;
};
