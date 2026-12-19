/**
 * The run's dollar limits. Every call reserves what it may spend before it
 * starts, and `claude --max-budget-usd` stops it there. Claude Code checks that
 * after each response, so a call can pass its reservation by its last response.
 */
import type {Measured, Spend} from './run-store.js';

/** The share of the cap finding may spend; the rest settles what it found and lands the fixes. */
const FINDING_SHARE = 0.75;

/** The share finding, re-judging and confirming may spend together. */
const SETTLING_SHARE = 0.85;

/** Batches before a stage's measured rate replaces its assumed one. */
export const BATCHES_PER_PROJECTION = 10;

// Until a kind of call has been answered once, a low cost may only be a call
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
  answeredKinds: ReadonlySet<string>;
  highestByKind: Readonly<Record<string, number>>;
  kind: string;
  limitUsd: number;
  reservedUsd: number;
  spentUsd: number;
};

const cents = (value: number): number => Number(value.toFixed(2));

/** Where finding stops under a run's cap. */
export const findingStop = (capUsd: number): number =>
  cents(capUsd * FINDING_SHARE);

/** Where re-judging and confirming stop under a run's cap. */
export const settlingStop = (capUsd: number): number =>
  cents(capUsd * SETTLING_SHARE);

/** Whether the next call fits under the limit, and the most it may spend. */
export const admitCall = ({
  answeredKinds,
  highestByKind,
  kind,
  limitUsd,
  reservedUsd,
  spentUsd,
}: AdmitRequest): {isAdmitted: boolean; reserveUsd: number} => {
  const reserveUsd = cents(
    Math.max(
      answeredKinds.has(kind) ? SMALLEST_RESERVE_USD : FIRST_RESERVE_USD,
      (highestByKind[kind] ?? 0) * RESERVE_MULTIPLE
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
}): {isMeasured: boolean; totalUsd: number} => {
  const isMeasuredStage = (stage: StageProgress): boolean =>
    stage.batchesDone >= BATCHES_PER_PROJECTION && stage.measured.units > 0;
  const left = stages.reduce((sum, stage) => {
    const rate =
      isMeasuredStage(stage) ?
        stage.measured.usd / stage.measured.units
      : stage.priorRate;

    return sum + Math.max(0, stage.totalUnits - stage.doneUnits) * rate;
  }, 0);

  return {
    isMeasured: stages.some((stage) => isMeasuredStage(stage)),
    totalUsd: cents(spentUsd + left),
  };
};
