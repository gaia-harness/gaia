/**
 * What a pull request's audit runs have cost so far, and what the next one is
 * likely to cost: the lines `gaia audit runs` prints, and the estimate a run
 * prints as it starts. Both read this machine's records alone.
 */
import {z} from 'zod';
import path from 'node:path';
import {auditLabel, duration, money} from './comment-format.js';
import type {AuditKind} from './comment-format.js';
import {runCostText} from './cost-table.js';
import {auditRecordSchema, listRecords, recordDirectory} from './record.js';
import type {RecordContext, RunEntry} from './run-record.js';
import {historyRoutes, readRunEntries} from './run-record.js';
import {parseJson} from './step-helpers.js';

/** Fewer past runs than this give no estimate. */
const MINIMUM_PAST_RUNS = 5;

type PastRun = RunEntry & {
  /** Read from a verdict record of a run that wrote no entry. */
  isOlderRecord?: true;
};

// Not strict, so a record with another driver's fields still counts.
const olderRecordSchema = z
  .object(
    auditRecordSchema.pick({
      accepted: true,
      audit_folder: true,
      cost_usd: true,
      head: true,
      pr: true,
      route: true,
      tier: true,
      verdict: true,
      wall_seconds: true,
      written_at: true,
    }).shape
  )
  .extend({route: z.literal(historyRoutes)});

const olderRuns = (
  context: RecordContext,
  recorded: ReadonlySet<string>
): PastRun[] =>
  (listRecords(context) ?? [])
    .filter((name) => name.startsWith('record-'))
    .flatMap((name) => {
      const file = path.join(recordDirectory(context.mainRoot), name);
      const parsed = olderRecordSchema.safeParse(
        parseJson(context.effects.readFile(file) ?? '')
      );

      if (!parsed.success || recorded.has(parsed.data.audit_folder)) return [];

      const {accepted, tier, written_at: writtenAt, ...record} = parsed.data;
      const audit =
        record.route === 'loop' ?
          'loop'
        : auditLabel({isSpecialistRequested: false, route: record.route});

      return [
        {
          ...record,
          audit,
          ended_at: writtenAt,
          // Only a clean verdict shows that no stage was cut short.
          is_every_stage_run: record.verdict === 'clean' ? true : undefined,
          isOlderRecord: true,
          requested_audit: audit,
          schema: 1,
          started_at: new Date(
            Date.parse(writtenAt) - (record.wall_seconds ?? 0) * 1000
          ).toISOString(),
          // Such a record says `full` where the run planned no tier: one that
          // stopped before its route, or a rerun on accepts.
          tier:
            record.route === 'none' || accepted !== undefined ?
              undefined
            : tier,
        } satisfies PastRun,
      ];
    });

/** Every run this machine recorded, on pull request `pr` when given, oldest first. */
export const readPastRuns = (
  context: RecordContext,
  pr?: number
): PastRun[] => {
  const entries = readRunEntries(context);
  const recorded = new Set(entries.map((entry) => entry.audit_folder));

  const runs: PastRun[] = [...entries, ...olderRuns(context, recorded)];

  return runs
    .filter((run) => pr === undefined || run.pr === pr)
    .toSorted((first, second) =>
      first.started_at.localeCompare(second.started_at)
    );
};

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

const tallyLine = (runs: readonly PastRun[]): string => {
  const label = 'Runs on this pull request, on this machine:';

  if (runs.length === 0) return `${label} none recorded`;

  // A verdict record is per head, so an older one may have replaced another
  // run's: what these add up to is never known to be the whole.
  const isCostLow = runs.some(
    (run) =>
      run.cost_usd === undefined ||
      run.has_unpriced === true ||
      run.isOlderRecord === true
  );
  const isTimeLow = runs.some(
    (run) => run.wall_seconds === undefined || run.isOlderRecord === true
  );
  const cost = money(sum(runs.map((run) => run.cost_usd ?? 0)));
  const wall = duration(sum(runs.map((run) => run.wall_seconds ?? 0)));
  const notClean = runs.filter((run) => run.verdict !== 'clean').length;
  // A row with no end is a run still going, one that was killed, or one whose
  // end could not be written, and nothing in the history tells them apart.
  const unfinished = runs.filter((run) => run.ended_at === undefined).length;
  const unfinishedNote =
    unfinished === 0 ? '' : `, ${unfinished} of them with no recorded end`;

  return [
    `${label} ${runs.length} (${notClean} not clean${unfinishedNote})`,
    `${isCostLow ? 'at least ' : ''}${cost}`,
    `${isTimeLow ? 'at least ' : ''}${wall}`,
  ].join(', ');
};

const outcomeOf = (run: PastRun): string => {
  // A start row holds `interrupted`, which only an end row can confirm.
  if (run.ended_at === undefined) return 'no recorded end';

  return run.stopped_on_findings === true ? 'parked on findings' : run.verdict;
};

const NOT_KNOWN = 'not known';

const durationText = (seconds: number | undefined): string =>
  seconds === undefined ? NOT_KNOWN : duration(Math.max(0, seconds));

/**
 * One Markdown row for each run. Its time runs from its own start to its
 * verdict, apart from the waits between runs.
 */
export const runsTable = (runs: readonly PastRun[]): string[] => [
  '| Run | Outcome | Raised | Fixed | Left | Cost | Time | Without the CI wait |',
  '|---:|---|---:|---:|---:|---:|---:|---:|',
  ...runs.map((run, index) => {
    const {ci_wait_seconds: wait, findings, wall_seconds: wall} = run;
    const cells = [
      index + 1,
      outcomeOf(run),
      findings?.raised ?? NOT_KNOWN,
      findings?.fixed ?? NOT_KNOWN,
      findings?.left ?? NOT_KNOWN,
      runCostText(run),
      durationText(wall),
      durationText(
        wall === undefined || wait === undefined ?
          undefined
        : wall - Math.round(wait)
      ),
    ];

    return `| ${cells.join(' | ')} |`;
  }),
];

// The part of the CI time before `run` that came after the run before it: the
// checks of a rerun on the same head ended before that one did.
const ciSecondsBetween = (
  previous: PastRun,
  run: PastRun
): number | undefined => {
  if (run.ci_before === undefined) return undefined;

  const from = Date.parse(previous.ended_at ?? previous.started_at);
  const to = Date.parse(run.started_at);

  return (
    sum(
      run.ci_before.map((span) =>
        Math.max(
          0,
          Math.min(Date.parse(span.completed_at), to) -
            Math.max(Date.parse(span.started_at), from)
        )
      )
    ) / 1000
  );
};

// The time from the first run's start to the clean verdict, once there is one.
const elapsedLine = (runs: readonly PastRun[]): string | undefined => {
  const first = runs[0];
  const last = runs.at(-1);

  if (first === undefined || last?.ended_at === undefined) return undefined;
  if (last.verdict !== 'clean') return undefined;

  const seconds = Math.round(
    (Date.parse(last.ended_at) - Date.parse(first.started_at)) / 1000
  );
  const waits = runs.flatMap((run, index) => {
    const previous = runs[index - 1];

    return [
      run.ci_wait_seconds,
      ...(previous === undefined ? [] : [ciSecondsBetween(previous, run)]),
    ];
  });
  const known = waits.filter((wait) => wait !== undefined);
  const without =
    known.length === waits.length ?
      `${duration(Math.max(0, seconds - Math.round(sum(known))))} without the CI wait`
    : 'the CI wait is not known';
  const bound =
    runs.some((run) => run.isOlderRecord === true) ? 'at least ' : '';

  return `From the first run's start to the clean verdict: ${bound}${duration(seconds)}; ${without}`;
};

// Interpolated between the two nearest values.
const quantile = (values: readonly number[], share: number): number => {
  const sorted = values.toSorted((first, second) => first - second);
  const position = (sorted.length - 1) * share;
  const low = sorted[Math.floor(position)] ?? 0;
  const high = sorted[Math.ceil(position)] ?? 0;

  return low + (high - low) * (position - Math.floor(position));
};

const spread = (
  values: readonly number[],
  format: (value: number) => string
): string =>
  `${format(quantile(values, 0.5))} (middle half ${format(quantile(values, 0.25))} to ${format(quantile(values, 0.75))})`;

/**
 * What the next run costs and takes if it audits the whole pull request, from
 * this repository's own past runs somebody asked the same audit of. Left out: a
 * run that audited less, stopped before it planned how much or cut a stage
 * short, that was interrupted or that called no model, and one whose cost or
 * time is not fully known. A run that parked on its findings with only the
 * CI wait left counts.
 */
export const estimateLine = (
  runs: readonly PastRun[],
  kind: AuditKind
): string => {
  const known = runs.flatMap(
    ({
      cost_usd: cost = 0,
      has_unpriced: isUnpriced,
      is_every_stage_run: isEveryStageRun,
      requested_audit: requested,
      tier,
      verdict,
      wall_seconds: wall,
    }) =>
      (
        requested === kind &&
        tier === 'full' &&
        isEveryStageRun === true &&
        verdict !== 'interrupted' &&
        isUnpriced !== true &&
        cost > 0 &&
        wall !== undefined
      ) ?
        [{cost, wall}]
      : []
  );
  const label = `Next ${kind} audit`;

  if (known.length < MINIMUM_PAST_RUNS) {
    return `${label}: no estimate yet (${known.length} of the ${MINIMUM_PAST_RUNS} past full runs it needs)`;
  }

  const costs = spread(
    known.map(({cost}) => cost),
    money
  );
  const walls = spread(
    known.map(({wall}) => wall),
    (seconds) => duration(Math.round(seconds))
  );

  return `${label}, median of ${known.length} past full runs: ${costs}, ${walls}`;
};

/**
 * What `gaia audit runs` prints: the pull request's tally, a table with a row
 * for each run, the line from the first run's start to the clean verdict once
 * there is one, then the estimate of each audit a person may pick next.
 */
export const runsLines = (context: RecordContext, pr: number): string[] => {
  const past = readPastRuns(context);
  const own = past.filter((run) => run.pr === pr);

  return [
    tallyLine(own),
    ...(own.length === 0 ? [] : ['', ...runsTable(own), '']),
    elapsedLine(own),
    estimateLine(past, 'default'),
    estimateLine(past, 'specialist'),
  ].filter((line) => line !== undefined);
};
