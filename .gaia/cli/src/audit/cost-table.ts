/** The cost table of a pull request body: the build, each audit run and the total. */
import {listAnd, money} from './comment-format.js';
import type {AuditKind} from './comment-format.js';
import type {RunEntry} from './run-record.js';

export type BuildReadout =
  BuildSpend | {missing: 'not recorded' | 'unavailable'};

/** What a run's row is read from. */
export type TableRun = Pick<
  RunEntry,
  'audit' | 'cost_usd' | 'has_unpriced' | 'has_unreported_call' | 'wall_seconds'
>;

/** What the usage ledger holds for the build, the audits' own sessions left out. */
type BuildSpend = {
  activeSeconds?: number;
  /** Undefined when a model it used has no price, or no rate table loads. */
  dollars?: number;
  /** Undefined when the readout is older than the field. */
  firstSpendAt?: string;
  /** The readout knows `activeSeconds` leaves some of the build out. */
  isActiveMinimum?: boolean;
  /** The readout knows `dollars` leaves some of the build out. */
  isCostMinimum?: boolean;
};

/** A figure, or the words that say why there is none. */
type Cell = {isMinimum?: boolean; value: number} | {missing: string};

type Row = {activeSeconds: Cell; cost: Cell; step: string; wallSeconds: Cell};

const NOT_KNOWN = {missing: 'not known'} as const satisfies Cell;

const NOT_RECORDED = {missing: 'not recorded'} as const satisfies Cell;

const NO_PRICE = {missing: 'no price'} as const satisfies Cell;

const NO_TOTAL_ROW = '| **Total** | - | - | - |';

const TOTAL_ROW = /^\| \*\*Total\*\* \|.*$/m;

const runNames = {
  default: 'Audit',
  loop: 'Full-loop audit',
  specialist: 'Specialist audit',
} as const satisfies Record<AuditKind, string>;

// To the second at any length, unlike the comment's `duration`: the rows have to
// add up to the total.
const exactDuration = (totalSeconds: number): string => {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) return `${hours}h${minutes}m${seconds}s`;

  return minutes > 0 ? `${minutes}m${seconds}s` : `${seconds}s`;
};

const figureText = (text: string, isMinimum: boolean): string =>
  isMinimum ? `at least ${text}` : text;

const cellText = (cell: Cell, format: (value: number) => string): string =>
  'value' in cell ?
    figureText(format(cell.value), cell.isMinimum === true)
  : cell.missing;

const knownOr = (
  value: number | undefined,
  missing: Cell,
  isMinimum?: boolean
): Cell => (value === undefined ? missing : {isMinimum, value});

const runCost = (run: TableRun): Cell => {
  if (run.cost_usd === undefined || run.has_unreported_call === true) {
    return NOT_RECORDED;
  }

  return run.has_unpriced === true ? NO_PRICE : {value: run.cost_usd};
};

const runRow = (run: TableRun, step: string): Row => ({
  // The run's whole time, its wait for CI included.
  activeSeconds: knownOr(run.wall_seconds, NOT_KNOWN),
  cost: runCost(run),
  step,
  wallSeconds: knownOr(run.wall_seconds, NOT_KNOWN),
});

// Repeated audits of one kind are numbered, so the total's note names one row.
const runRows = (runs: readonly TableRun[]): Row[] =>
  runs.map((run, index) => {
    const isSameKind = (other: TableRun): boolean => other.audit === run.audit;
    const name = runNames[run.audit];

    return runRow(
      run,
      runs.filter(isSameKind).length > 1 ?
        `${name} ${runs.slice(0, index + 1).filter(isSameKind).length}`
      : name
    );
  });

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

// From the build's first spend to now; undefined when that start is not known,
// or lies so late that the audits alone took longer.
const wallClock = (
  build: BuildReadout,
  auditSeconds: number,
  now: Date
): number | undefined => {
  if ('missing' in build || build.firstSpendAt === undefined) {
    return undefined;
  }

  const seconds = Math.floor(
    (now.getTime() - Date.parse(build.firstSpendAt)) / 1000
  );

  return seconds < auditSeconds ? undefined : seconds;
};

const buildRow = (build: BuildReadout, wallSeconds: Cell): Row => {
  if ('missing' in build) {
    return {activeSeconds: NOT_KNOWN, cost: build, step: 'Build', wallSeconds};
  }

  return {
    activeSeconds: knownOr(
      build.activeSeconds,
      NOT_KNOWN,
      build.isActiveMinimum
    ),
    // To the cent, as the audits' are, so the shown rows add up to the total.
    cost:
      build.dollars === undefined ?
        NO_PRICE
      : {
          isMinimum: build.isCostMinimum,
          value: Number(build.dollars.toFixed(2)),
        },
    step: 'Build',
    wallSeconds,
  };
};

// The sum of the known cells, naming the rows it leaves out.
const totalText = (
  rows: readonly Row[],
  column: 'activeSeconds' | 'cost',
  format: (value: number) => string
): string => {
  const known = rows.flatMap((row) => {
    const cell = row[column];

    return 'value' in cell ? [cell] : [];
  });

  if (known.length === 0) return NOT_KNOWN.missing;

  const missing = rows
    .filter((row) => 'missing' in row[column])
    .map((row) => row.step);
  const total = figureText(
    format(sum(known.map((cell) => cell.value))),
    known.some((cell) => cell.isMinimum === true)
  );

  return missing.length === 0 ? total : `${total}, without ${listAnd(missing)}`;
};

/** `isDone`: the run that is publishing ended clean, so the total is final. */
export const costTable = ({
  build,
  isDone,
  now,
  runs,
}: {
  build: BuildReadout;
  isDone: boolean;
  now: Date;
  runs: readonly TableRun[];
}): string => {
  const auditSeconds = sum(runs.map((run) => run.wall_seconds ?? 0));
  const wall = wallClock(build, auditSeconds, now);
  // Spend missing from the readout may include the build's first, so the time
  // since the first recorded one is then a minimum.
  const isWallMinimum = 'missing' in build ? false : build.isCostMinimum;
  const rows = [
    buildRow(
      build,
      wall === undefined ? NOT_KNOWN : (
        {isMinimum: isWallMinimum, value: wall - auditSeconds}
      )
    ),
    ...runRows(runs),
  ];

  return [
    '| Step | Cost | Active | Wall clock |',
    '|---|---:|---:|---:|',
    ...rows.map(
      ({activeSeconds, cost, step, wallSeconds}) =>
        `| ${step} | ${cellText(cost, money)} | ${cellText(activeSeconds, exactDuration)} | ${cellText(wallSeconds, exactDuration)} |`
    ),
    isDone ?
      `| **Total** | **${totalText(rows, 'cost', money)}** | **${totalText(rows, 'activeSeconds', exactDuration)}** | **${cellText(knownOr(wall, NOT_KNOWN, isWallMinimum), exactDuration)}** |`
    : NO_TOTAL_ROW,
  ].join('\n');
};

/** `block` with its total row's cells at `-`. */
export const withoutTotal = (block: string): string =>
  block.replace(TOTAL_ROW, NO_TOTAL_ROW);
