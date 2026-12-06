/**
 * The CI wait after the audit's last push. A required check that was not red
 * (`wasRed`) at the head the audit started from and fails now is the audit's to
 * fix; one that was already red then is listed and never blamed on it.
 */
import path from 'node:path';
import {AuditStop} from './model.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';

export type CiResult =
  {findings: Finding[]; kind: 'new-failures'} | {kind: 'green'};

type CheckRow = {
  id: number;
  name: string;
  state: CheckState;
  url: string;
};

// 'stopped' is a run that never finished (cancelled, stale, action_required):
// it fails the head it sits on but is no evidence the check was red.
type CheckState = 'fail' | 'pass' | 'pending' | 'stopped';

// 45 minutes bounds a full CI run with room for a queue, and a wait past it
// holds the whole audit open. The script sleeps between reads only, so
// (attempts - 1) intervals make up the bound.
const WAIT_BOUND_MINUTES = 45;
const WAIT_INTERVAL_SECONDS = 30;
const WAIT_ATTEMPTS = (WAIT_BOUND_MINUTES * 60) / WAIT_INTERVAL_SECONDS + 1;

const LOG_TAIL_LINES = 60;

// The audit's own status is not a CI check: the driver's publish step posts
// it after the flow ends.
const AUDIT_STATUS = 'GAIA-Audit';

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

const checkRunState = (conclusion: unknown): CheckState => {
  if (typeof conclusion !== 'string') return 'pending';
  if (PASSING_CONCLUSIONS.has(conclusion)) return 'pass';

  if (STOPPED_CONCLUSIONS.has(conclusion)) return 'stopped';

  return FAILING_CONCLUSIONS.has(conclusion) ? 'fail' : 'pending';
};

const commitStatusState = (state: unknown): CheckState => {
  if (state === 'success') return 'pass';

  return state === 'failure' || state === 'error' ? 'fail' : 'pending';
};

const readRows = (
  context: FlowContext,
  sha: string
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
      {cwd: context.root}
    );

    return result.exitCode === 0 ? result.stdout : undefined;
  };
  const runs = read(
    'check-runs',
    '.check_runs[] | {id, name, state: .conclusion, url: .details_url}'
  );
  const statuses = read(
    'statuses',
    '.[] | {id, name: .context, state, url: .target_url}'
  );

  if (runs === undefined || statuses === undefined) return undefined;

  const toRow =
    (toState: (value: unknown) => CheckState) =>
    (row: Record<string, unknown>): CheckRow => ({
      id: typeof row.id === 'number' ? row.id : 0,
      name: String(row.name),
      state: toState(row.state),
      url: typeof row.url === 'string' ? row.url : '',
    });

  return [
    ...parseLines(runs).map(toRow(checkRunState)),
    ...parseLines(statuses).map(toRow(commitStatusState)),
  ];
};

/**
 * Whether a check was already red at a head: its newest finished run (newest
 * id, a later row on a tie) concluded in failure. A cancelled run is no
 * verdict, and a rerun that passed supersedes the failure it reran.
 */
const wasRed = (rows: readonly CheckRow[], name: string): boolean => {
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
const stateOf = (rows: readonly CheckRow[], name: string): CheckState => {
  const own = rows.filter((row) => row.name === name);

  if (own.some((row) => row.state === 'fail' || row.state === 'stopped')) {
    return 'fail';
  }

  return own.some((row) => row.state === 'pass') ? 'pass' : 'pending';
};

/**
 * The required contexts the base branch declares, read by the wait script's
 * own library so the set has one reader.
 */
const readRequiredNames = (context: FlowContext): string[] | undefined => {
  const base = context.effects.run(
    'gh',
    [
      'pr',
      'view',
      String(context.pr),
      '--json',
      'baseRefName',
      '--jq',
      '.baseRefName',
    ],
    {cwd: context.root}
  );
  const baseBranch = base.stdout.trim();

  if (base.exitCode !== 0 || baseBranch === '') return undefined;

  const declared = context.effects.run(
    'bash',
    [
      '-c',
      'REPO=""; . "$1" && resolve_declared_required "$2" && printf "%s" "$DECLARED_REQUIRED"',
      'read-required',
      path.join(
        context.machineryRoot,
        '.gaia/scripts/pr-wait-merge-green-lib.sh'
      ),
      baseBranch,
    ],
    {cwd: context.root}
  );

  if (declared.exitCode !== 0) return undefined;

  try {
    const parsed: unknown = JSON.parse(declared.stdout);

    return Array.isArray(parsed) ?
        parsed.filter(
          (name): name is string =>
            typeof name === 'string' && name !== AUDIT_STATUS
        )
      : undefined;
  } catch {
    return undefined;
  }
};

// Checks from one workflow run share its log: `logs` holds each run's log,
// fetched once.
const failureLogTail = (
  context: FlowContext,
  row: CheckRow | undefined,
  logs: Map<string, string>
): string => {
  const runId = /\/actions\/runs\/(\d+)/.exec(row?.url ?? '')?.[1];

  if (runId === undefined) {
    return `no job log is available for this check (${row?.url ?? 'no link'})`;
  }

  const log =
    logs.get(runId) ??
    context.effects.run('gh', ['run', 'view', runId, '--log-failed'], {
      cwd: context.root,
    }).stdout;

  logs.set(runId, log);

  const tail = log.trimEnd().split('\n').slice(-LOG_TAIL_LINES).join('\n');

  return tail === '' ? `the failed job's log is empty (${row?.url})` : tail;
};

const sleep = async (
  context: FlowContext,
  milliseconds: number
): Promise<void> =>
  new Promise((resolve) => {
    context.effects.setTimer(milliseconds, resolve);
  });

const unreadable = (): AuditStop =>
  new AuditStop('parked', 'CI failed and its checks could not be read');

/**
 * The wait script stops at the first required failure. When every failure
 * was already red before the audit, the other required checks may still be
 * running, so this keeps reading until none is pending or the bound runs out:
 * calling CI clean at that moment would pass checks nobody saw finish.
 */
const settledRows = async (
  context: FlowContext,
  head: string,
  baseline: {before: readonly CheckRow[]; required: readonly string[]}
): Promise<CheckRow[]> => {
  const {before, required} = baseline;

  for (let attempt = 1; ; attempt += 1) {
    const now = readRows(context, head);

    if (now === undefined) throw unreadable();

    const isAnyBlamed = required.some(
      (name) => stateOf(now, name) === 'fail' && !wasRed(before, name)
    );
    const isAnyPending = required.some(
      (name) => stateOf(now, name) === 'pending'
    );

    if (isAnyBlamed || !isAnyPending) return now;

    if (attempt >= WAIT_ATTEMPTS) {
      throw new AuditStop('parked', 'CI did not finish');
    }

    // eslint-disable-next-line no-await-in-loop -- each read waits out the interval after the one before it
    await sleep(context, WAIT_INTERVAL_SECONDS * 1000);
  }
};

const classifyFailures = async (context: FlowContext): Promise<CiResult> => {
  const required = readRequiredNames(context);
  const head = context.effects
    .run('git', ['-C', context.root, 'rev-parse', 'HEAD'])
    .stdout.trim();
  const before = readRows(context, context.preAuditHead);

  if (required === undefined || head === '' || before === undefined) {
    throw unreadable();
  }

  const now = await settledRows(context, head, {before, required});
  const failing = required.filter((name) => stateOf(now, name) === 'fail');
  const blamed = failing.filter((name) => !wasRed(before, name));
  const preexisting = failing.filter((name) => wasRed(before, name));

  for (const name of preexisting) {
    if (!context.state.ciPreexisting.includes(name)) {
      context.state.ciPreexisting.push(name);
    }
  }

  logEvent(context, {blamed, kind: 'ci', preexisting});

  if (blamed.length === 0) return {kind: 'green'};

  const logs = new Map<string, string>();
  const raw = blamed.map((name) => ({
    category: 'ci',
    failure_scenario: failureLogTail(
      context,
      now.find(
        (row) =>
          row.name === name && (row.state === 'fail' || row.state === 'stopped')
      ),
      logs
    ),
    file: name,
    severity: 'Critical',
    summary: `required check ${name} was not red before the audit and fails now`,
  }));

  return {findings: addFindings(context, 'ci', raw), kind: 'new-failures'};
};

/**
 * Waits, once, for the required checks still running at the head the audit
 * started from, before the audit's first push. That push cancels them, and a
 * cancelled run is no verdict, so a failure already there would be blamed on
 * the audit. A check with no run yet is not waited for: it may never start.
 * At the bound the push goes ahead, and a cancelled check is blamed as before.
 */
export const settlePreAuditCi = async (context: FlowContext): Promise<void> => {
  if (context.state.isPreAuditCiSettled) return;

  context.state.isPreAuditCiSettled = true;

  const required = readRequiredNames(context);

  if (required === undefined) return;

  for (let attempt = 1; attempt <= WAIT_ATTEMPTS; attempt += 1) {
    const rows = readRows(context, context.preAuditHead);
    const running = required.filter(
      (name) =>
        rows?.some((row) => row.name === name && row.state === 'pending') &&
        !wasRed(rows, name) &&
        stateOf(rows, name) !== 'pass'
    );

    if (rows === undefined || running.length === 0) return;

    logEvent(context, {attempt, kind: 'pre-audit-ci-wait', running});
    // eslint-disable-next-line no-await-in-loop -- each read waits out the interval after the one before it
    await sleep(context, WAIT_INTERVAL_SECONDS * 1000);
  }
};

/** Waits for CI after the last push; parks on a timeout, a conflict, a closed pull request or a refusal. */
export const waitForCi = async (context: FlowContext): Promise<CiResult> => {
  const waited = context.effects.run(
    'bash',
    [
      path.join(context.machineryRoot, '.gaia/scripts/pr-wait-merge.sh'),
      '--pr',
      String(context.pr),
      '--until-green',
      '--attempts',
      String(WAIT_ATTEMPTS),
      '--interval',
      String(WAIT_INTERVAL_SECONDS),
    ],
    {cwd: context.root}
  );

  logEvent(context, {exitCode: waited.exitCode, kind: 'ci-wait'});

  if (waited.exitCode === 0) return {kind: 'green'};

  if (waited.exitCode === 2) {
    throw new AuditStop(
      'parked',
      `the CI wait was refused: ${waited.stderr.trim().slice(0, 200)}`
    );
  }

  if (waited.exitCode === 3) {
    throw new AuditStop(
      'parked',
      'the base branch conflicts with the pull request'
    );
  }
  if (waited.exitCode === 4) return classifyFailures(context);
  if (waited.exitCode === 5) throw new AuditStop('parked', 'CI did not finish');

  if (waited.exitCode === 6) {
    throw new AuditStop(
      'parked',
      'the pull request was closed without merging'
    );
  }

  throw new AuditStop(
    'interrupted',
    `the CI wait stopped (exit ${waited.exitCode})`
  );
};
