/**
 * The check rows GitHub reports for one commit, check runs and commit
 * statuses alike, and of each workflow a ruleset requires, each reduced to one
 * state.
 */
import {readWorkflowRuns} from './ci-workflows.js';
import type {FlowContext} from './state.js';
import {GH_TIMEOUT_SECONDS} from './step-helpers.js';

export type CheckRow = {
  /** When a check run ended; a commit status carries no such time. */
  completedAt?: string;
  id: number;
  /** A check run of a GitHub Actions job, which can carry annotations. */
  isActionsRun?: boolean;
  /** A GitHub Actions job, or a required workflow's run, that is queued or running, and needs no person to go on. */
  isRunningAction?: boolean;
  /** A check run GitHub skipped, which `state` reads as a pass. */
  isSkipped?: boolean;
  name: string;
  startedAt?: string;
  state: CheckState;
  url: string;
};

// 'stopped' is a run that gave no verdict (cancelled, stale, action_required, or
// a failure `stopCancelledLegs` finds only reports cancelled legs): it fails the
// head it sits on but is no evidence the check was red.
export type CheckState = 'fail' | 'pass' | 'pending' | 'stopped';

/** The GitHub Actions run a check's `url` belongs to, if any. */
export const runIdOf = (url: string): string | undefined =>
  /\/actions\/runs\/(\d+)/.exec(url)?.[1];

const PASSING_CONCLUSIONS = new Set(['neutral', 'skipped', 'success']);

const STOPPED_CONCLUSIONS = new Set(['action_required', 'cancelled', 'stale']);

const FAILING_CONCLUSIONS = new Set([
  'failure',
  'startup_failure',
  'timed_out',
]);

const parseLines = (text: string): Record<string, unknown>[] =>
  text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        const parsed = JSON.parse(line) as unknown;

        return parsed !== null && typeof parsed === 'object' ?
            [Object.fromEntries(Object.entries(parsed))]
          : [];
      } catch {
        return [];
      }
    });

// GitHub can give a check run its conclusion and never mark it completed. `gh pr
// checks` lists such a check as pending, so it is no result yet.
const isCompletedRun = ({state, status}: Record<string, unknown>): boolean =>
  typeof state === 'string' &&
  (typeof status !== 'string' || status === 'completed');

const checkRunState = (conclusion: unknown): CheckState => {
  if (typeof conclusion !== 'string') return 'pending';
  if (PASSING_CONCLUSIONS.has(conclusion)) return 'pass';

  if (STOPPED_CONCLUSIONS.has(conclusion)) return 'stopped';

  return FAILING_CONCLUSIONS.has(conclusion) ? 'fail' : 'pending';
};

// `waiting` is a job held for a person's approval, such as a protected
// environment's.
const isRunningAction = (row: Record<string, unknown>): boolean =>
  row.app === 'github-actions' &&
  // A job with a conclusion has ended, even one never marked completed.
  typeof row.state !== 'string' &&
  row.status !== 'waiting';

const commitStatusState = (state: unknown): CheckState => {
  if (state === 'success') return 'pass';

  return state === 'failure' || state === 'error' ? 'fail' : 'pending';
};

// The statuses endpoint lists every status ever posted, so a context that
// failed and then passed would otherwise still read as failed. It lists newest
// first, which settles a tie.
const newestPerName = (rows: readonly CheckRow[]): CheckRow[] => {
  const newest = new Map<string, CheckRow>();

  for (const row of rows) {
    const held = newest.get(row.name);

    if (held === undefined || row.id > held.id) newest.set(row.name, row);
  }

  return [...newest.values()];
};

const toRow =
  (toState: (value: unknown) => CheckState) =>
  (row: Record<string, unknown>): CheckRow => ({
    id: typeof row.id === 'number' ? row.id : 0,
    name: String(row.name),
    state: toState(row.state),
    url: typeof row.url === 'string' ? row.url : '',
  });

const runRow = (row: Record<string, unknown>): CheckRow => ({
  ...toRow(checkRunState)(row),
  ...(!isCompletedRun(row) && {state: 'pending'}),
  ...(typeof row.completed_at === 'string' && {completedAt: row.completed_at}),
  ...(typeof row.started_at === 'string' && {startedAt: row.started_at}),
  isActionsRun: row.app === 'github-actions',
  isRunningAction: isRunningAction(row),
  isSkipped: row.state === 'skipped',
});

// A workflow run holds jobs, so it carries no annotations, and its own start is
// its first attempt's: the jobs GitHub lists are the newest attempt's.
const workflowRow = (run: CheckRow, checks: readonly CheckRow[]): CheckRow => {
  const jobs = checks.filter(({url}) => runIdOf(url) === runIdOf(run.url));
  const [startedAt = run.startedAt] = jobs
    .flatMap((job) => job.startedAt ?? [])
    .toSorted((first, second) => Date.parse(first) - Date.parse(second));

  return {...run, isActionsRun: false, startedAt};
};

/**
 * The rows of `sha`, with one for each workflow among `required` that a pull
 * request or merge queue event ran there. A push or manual run of it gives none.
 */
export const readRows = (
  context: Pick<FlowContext, 'effects' | 'machineryRoot' | 'root'>,
  sha: string,
  required: readonly string[]
): CheckRow[] | undefined => {
  const read = (suffix: string, filter: string): string | undefined => {
    const result = context.effects.run(
      'gh',
      [
        'api',
        '--paginate',
        `repos/{owner}/{repo}/commits/${sha}/${suffix}`,
        '--jq',
        filter,
      ],
      // One gh call with no grandchild, so the spawn's own deadline bounds it.
      {cwd: context.root, timeoutSeconds: GH_TIMEOUT_SECONDS}
    );

    return result.exitCode === 0 ? result.stdout : undefined;
  };
  const runs = read(
    'check-runs',
    '.check_runs[] | {app: .app.slug, completed_at, id, name, started_at, state: .conclusion, status, url: .details_url}'
  );
  const statuses = read(
    'statuses',
    '.[] | {id, name: .context, state, url: .target_url}'
  );

  const workflows = readWorkflowRuns(context, sha, required);

  if (runs === undefined || statuses === undefined || workflows === undefined) {
    return undefined;
  }

  const checks = parseLines(runs).map((row) => runRow(row));

  return [
    ...checks,
    ...parseLines(workflows).map((run) => workflowRow(runRow(run), checks)),
    ...newestPerName(parseLines(statuses).map(toRow(commitStatusState))),
  ];
};

/** A time in which checks ran. */
export type CiSpan = {completedAt: string; startedAt: string};

// GitHub creates a job that waits on others a moment after the last of them
// ends, so one read in that gap shows neither that job nor anything running.
const MISSING_CHECK_REREAD_SECONDS = 10;

/**
 * `readRows`, read a second time when a required check has no run although
 * Actions jobs ran there and none runs now.
 */
export const readSettledRows = (
  context: Pick<FlowContext, 'effects' | 'machineryRoot' | 'root'>,
  sha: string,
  required: readonly string[]
): CheckRow[] | undefined => {
  const rows = readRows(context, sha, required);

  if (
    rows === undefined ||
    !rows.some((row) => row.isActionsRun === true) ||
    rows.some((row) => row.isRunningAction === true) ||
    required.every((name) => rows.some((row) => row.name === name))
  ) {
    return rows;
  }

  context.effects.run('sleep', [String(MISSING_CHECK_REREAD_SECONDS)], {
    cwd: context.root,
    timeoutSeconds: GH_TIMEOUT_SECONDS,
  });

  return readRows(context, sha, required);
};

// The notice title the required jobs of tests.yml and cli-tests.yml write when
// their Node legs were cancelled and none failed. Such a job has to fail then, so
// its conclusion alone reads as a red check. audit-ci-tests.yml writes no such
// notice, so its cancelled shards still read as red.
const CANCELLED_LEGS_TITLE = 'Cancelled legs';

/**
 * The rows with each failure that only reports cancelled legs turned into
 * 'stopped', for the checks named. Undefined when an annotation read fails.
 */
export const stopCancelledLegs = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  rows: readonly CheckRow[],
  names: readonly string[]
): CheckRow[] | undefined => {
  const read: CheckRow[] = [];

  for (const row of rows) {
    if (
      row.isActionsRun !== true ||
      row.state !== 'fail' ||
      !names.includes(row.name)
    ) {
      read.push(row);
    } else {
      const titles = context.effects.run(
        'gh',
        [
          'api',
          '--paginate',
          `repos/{owner}/{repo}/check-runs/${row.id}/annotations`,
          '--jq',
          '.[].title',
        ],
        {cwd: context.root, timeoutSeconds: GH_TIMEOUT_SECONDS}
      );

      if (titles.exitCode !== 0) return undefined;

      read.push(
        titles.stdout.split('\n').includes(CANCELLED_LEGS_TITLE) ?
          {...row, state: 'stopped'}
        : row
      );
    }
  }

  return read;
};

/**
 * Whether a check was already red at a head: its newest finished run (newest
 * id, a later row on a tie) concluded in failure. A cancelled run is no
 * verdict, and a rerun that passed supersedes the failure it reran.
 */
export const wasRed = (rows: readonly CheckRow[], name: string): boolean => {
  const finished = rows.filter(
    (row) => row.name === name && (row.state === 'fail' || row.state === 'pass')
  );
  const newest = finished.reduce<CheckRow | undefined>(
    (best, row) => (best === undefined || row.id >= best.id ? row : best),
    undefined
  );

  return newest?.state === 'fail';
};

/** A name fails when any of its rows fails or stopped, passes when any passes. */
export const stateOf = (
  rows: readonly CheckRow[],
  name: string
): CheckState => {
  const own = rows.filter((row) => row.name === name);

  if (own.some((row) => row.state === 'fail' || row.state === 'stopped')) {
    return 'fail';
  }

  return own.some((row) => row.state === 'pass') ? 'pass' : 'pending';
};

/** Whether a check has a row still to finish, or none yet: one passed row does not finish a name. */
export const isAnyRowPending = (
  rows: readonly CheckRow[],
  name: string
): boolean =>
  stateOf(rows, name) === 'pending' ||
  rows.some((row) => row.name === name && row.state === 'pending');

/**
 * Whether a check has not finished at a head and still can: one of its runs is
 * still to finish, whatever the others gave. GitHub reports no run for a job
 * that waits on others until those end, so a check with no run counts while any
 * Actions job there runs, and not after: a path-filtered or renamed check never
 * starts.
 */
export const isUnfinished = (
  rows: readonly CheckRow[],
  name: string
): boolean => {
  const own = rows.filter((row) => row.name === name);

  return own.length === 0 ?
      rows.some((row) => row.isRunningAction === true)
    : own.some((row) => row.state === 'pending');
};

/**
 * When checks ran on the head, from the first start to the last end of the
 * `required` ones, as spans that do not overlap: a time in which nothing ran,
 * such as the hours before somebody reran a flake, is in none. Between those two
 * times every check counts, since a required one may wait on a job that is not.
 * With a required check unfinished they run from the first start of any check to
 * `now`. Undefined when no required check ran and none is to come, or when one
 * that did names no times, as a commit status never does.
 */
export const ciSpansOf = (
  rows: readonly CheckRow[],
  required: readonly string[],
  now: Date
): CiSpan[] | undefined => {
  // A head just pushed has no check yet.
  if (rows.length === 0) return [];

  const isAnyUnfinished = required.some((name) => isUnfinished(rows, name));
  const timed = rows
    .map(({completedAt, name, startedAt = '', state}) => ({
      end:
        completedAt === undefined && state === 'pending' ?
          now.getTime()
        : Date.parse(completedAt ?? ''),
      name,
      start: Date.parse(startedAt),
    }))
    .filter(({end, start}) => !Number.isNaN(end) && !Number.isNaN(start));
  const isUntimed = rows.some(
    ({completedAt, name, startedAt, state}) =>
      state !== 'pending' &&
      required.includes(name) &&
      Number.isNaN(Date.parse(startedAt ?? '') + Date.parse(completedAt ?? ''))
  );

  if (isUntimed) return undefined;

  const own =
    isAnyUnfinished ? timed : timed.filter(({name}) => required.includes(name));

  if (own.length === 0) return undefined;

  const from = Math.min(...own.map(({start}) => start));
  const to =
    isAnyUnfinished ? now.getTime() : Math.max(...own.map(({end}) => end));
  const spans: {end: number; start: number}[] = [];

  for (const row of timed.toSorted(
    (first, second) => first.start - second.start
  )) {
    const start = Math.max(row.start, from);
    const end = Math.min(row.end, to);
    const last = spans.at(-1);

    if (last !== undefined && start <= last.end) {
      last.end = Math.max(last.end, end);
    } else if (start < end) {
      spans.push({end, start});
    }
  }

  return spans.map(({end, start}) => ({
    completedAt: new Date(end).toISOString(),
    startedAt: new Date(start).toISOString(),
  }));
};
