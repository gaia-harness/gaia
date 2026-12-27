/**
 * The CI wait after the audit's last push. A required check that was not red
 * (`wasRed`) at the head the audit started from and fails now is the audit's to
 * fix; one that was already red then is listed and never blamed on it.
 */
import path from 'node:path';
import {AuditStop, unfinishedPark} from './audit-stop.js';
import type {CheckRow, CiSpan} from './ci-checks.js';
import {
  ciSpansOf,
  isUnfinished,
  readRows,
  readSettledRows,
  runIdOf,
  stateOf,
  stopCancelledLegs,
  wasRed,
} from './ci-checks.js';
import {gatheredBy, tailPerJob} from './ci-log-tail.js';
import type {CiReadContext} from './ci-required.js';
import {readDeclaredNames, readRequiredNames} from './ci-required.js';
import {rerunStuckChecks} from './ci-rerun.js';
import {TIMED_OUT_EXIT} from './effects.js';
import {isHeadMoved, leftHead} from './head-check.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';
import {GH_TIMEOUT_SECONDS, sleep} from './step-helpers.js';

export type CiResult =
  {findings: Finding[]; kind: 'new-failures'} | {kind: 'green'};

/** One wait's answer: `unfinished` when its bound ran out first. */
type CiWait = CiResult | {kind: 'unfinished'};

// 45 minutes bounds a full CI run with room for a queue, and a wait past it
// holds the whole audit open. The script sleeps between reads only, so
// (attempts - 1) intervals make up the bound.
const WAIT_BOUND_MINUTES = 45;
const WAIT_INTERVAL_SECONDS = 30;
const WAIT_ATTEMPTS = (WAIT_BOUND_MINUTES * 60) / WAIT_INTERVAL_SECONDS + 1;

// The script bounds its attempts but not a gh call hung inside one, so the
// whole wait gets a deadline: its sleeps plus room for the reads themselves.
const WAIT_DEADLINE_SECONDS = (WAIT_BOUND_MINUTES + 15) * 60;

// Both waits take this stage name, so progress and the stage-time events show them as one stage.
export const CI_WAIT_STAGE = 'Waiting for CI';

// Checks from one workflow run share its log: `runs` holds each run's log and
// job times, fetched once.
const failureLogTail = (
  context: FlowContext,
  row: CheckRow | undefined,
  {
    required,
    runs,
  }: {
    required: readonly string[];
    runs: Map<string, {jobTimes: string; log: string}>;
  }
): string => {
  const runId = runIdOf(row?.url ?? '');

  if (runId === undefined) {
    return `no job log is available for this check (${row?.url ?? 'no link'})`;
  }

  const view = (...query: string[]): string =>
    context.effects.run('gh', ['run', 'view', runId, ...query], {
      cwd: context.root,
      timeoutSeconds: GH_TIMEOUT_SECONDS,
    }).stdout;
  const run = runs.get(runId) ?? {
    jobTimes: view(
      '--json',
      'jobs',
      '--jq',
      '.jobs[] | [.name, .startedAt, .completedAt] | @tsv'
    ),
    log: view('--log-failed'),
  };

  runs.set(runId, run);

  const tail = tailPerJob(run.log.trimEnd().split('\n'), {
    isGathered: gatheredBy(run.jobTimes, row?.name, required),
    ownJob: row?.name,
  }).join('\n');

  return tail === '' ? `the failed job's log is empty (${row?.url})` : tail;
};

export type StartChecks = {
  /** When CI ran on the head, if GitHub says. */
  ciBefore?: CiSpan[];
  /** Why the audit may not start. */
  problem?: string;
};

/**
 * Whether an audit may start on `head`, and when its required checks ran. It
 * may not start on a required check red, cancelled or not yet finished there.
 * The CI wait lists a check already red at the starting head as pre-existing
 * and never fixes it, so a run started on one is spent for nothing. Checks
 * that cannot be read refuse too. With `isEveryRowRequired`, for a start that
 * waits for no CI of its own, a required check that never started on the head
 * refuses as well.
 */
export const readStartChecks = (
  context: CiReadContext,
  head: string,
  {isEveryRowRequired = false}: {isEveryRowRequired?: boolean} = {}
): StartChecks => {
  const required = readRequiredNames(context);
  const rows =
    required === undefined ? undefined : (
      readSettledRows(context, head, required)
    );

  if (required === undefined || rows === undefined) {
    return {
      problem: `cannot read PR ${context.pr}'s required checks with gh`,
    };
  }

  const red = required.find((name) => stateOf(rows, name) === 'fail');

  if (red !== undefined) {
    return {
      problem: `required check ${red} is red or cancelled on the head; fix or rerun it, then run the audit again`,
    };
  }

  const unfinished = required.find((name) => isUnfinished(rows, name));

  if (unfinished !== undefined) {
    return {
      problem:
        rows.some((row) => row.name === unfinished) ?
          `required check ${unfinished} has not passed on the head yet; wait for every required check to pass, then run the audit again`
        : `required check ${unfinished} has no run on the head yet and may be waiting for the GitHub Actions jobs still queued or running there, such as ${rows.find((row) => row.isRunningAction)?.name}; wait for them to finish, or cancel one that is stuck, then run the audit again`,
    };
  }

  // Waiting never ends a check that has not started.
  const unstarted =
    isEveryRowRequired ?
      required.find((name) => stateOf(rows, name) === 'pending')
    : undefined;

  return unstarted === undefined ?
      {ciBefore: ciSpansOf(rows, required)}
    : {
        problem: `required check ${unstarted} has no run on the head; start one there (workflow_dispatch where its workflow allows it) before an accepted park can end. If nothing can start it, an accept cannot end an audit of this pull request: delete .gaia/local/protected/audit/accept-${head}.json and run the audit again for a full audit`,
      };
};

const unreadable = (): AuditStop =>
  new AuditStop('parked', 'CI failed and its checks could not be read');

/**
 * The wait script stops at the first required failure. When every failure
 * was already red before the audit, the other required checks may still be
 * running, so this keeps reading until none is pending or the bound runs out:
 * calling CI clean at that moment would pass checks nobody saw finish.
 * Undefined when the bound ran out.
 */
const settledRows = async (
  context: FlowContext,
  head: string,
  baseline: {before: readonly CheckRow[]; required: readonly string[]}
): Promise<CheckRow[] | undefined> => {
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

    if (attempt >= WAIT_ATTEMPTS) return undefined;

    // eslint-disable-next-line no-await-in-loop -- each read waits out the interval after the one before it
    await sleep(context, WAIT_INTERVAL_SECONDS * 1000);
  }
};

// Never HEAD itself: somebody may have moved it during the wait, and the checks
// there can be another pull request's.
const auditedCommit = ({preAuditHead, state}: FlowContext): string =>
  leftHead(state.fixes, preAuditHead);

// Once HEAD has moved, a person's push may have cancelled the checks on the
// commit the run left, which is no verdict on its fix. Until then a cancelled
// check counts as failed.
const withoutCancelled = (
  context: FlowContext,
  rows: CheckRow[],
  required: readonly string[]
): CheckRow[] => {
  if (!isHeadMoved(context)) return rows;

  const read = stopCancelledLegs(context, rows, required);

  if (read === undefined) throw unreadable();

  return read.filter(({state}) => state !== 'stopped');
};

const classifyFailures = async (context: FlowContext): Promise<CiWait> => {
  const required = readRequiredNames(context);
  const head = auditedCommit(context);
  const rows = readRows(context, context.preAuditHead);

  if (required === undefined || rows === undefined) {
    throw unreadable();
  }

  const before = stopCancelledLegs(context, rows, required);

  if (before === undefined) throw unreadable();

  const settled = await settledRows(context, head, {before, required});

  if (settled === undefined) return {kind: 'unfinished'};

  const now = withoutCancelled(context, settled, required);

  const failing = required.filter((name) => stateOf(now, name) === 'fail');
  const blamed = failing.filter((name) => !wasRed(before, name));
  const preexisting = failing.filter((name) => wasRed(before, name));

  for (const name of preexisting) {
    if (!context.state.ciPreexisting.includes(name)) {
      context.state.ciPreexisting.push(name);
    }
  }

  logEvent(context, {blamed, kind: 'ci', preexisting});

  if (blamed.length === 0) {
    // Nobody saw these pass, so the run must not end clean even if HEAD moves back.
    if (
      required.some(
        (name) =>
          stateOf(settled, name) === 'fail' && stateOf(now, name) !== 'fail'
      )
    ) {
      throw new AuditStop(
        'parked',
        'required CI checks were cancelled or gave no verdict on the commit the audit left'
      );
    }

    return {kind: 'green'};
  }

  const runs = new Map<string, {jobTimes: string; log: string}>();
  const raw = blamed.map((name) => ({
    category: 'ci',
    failure_scenario: failureLogTail(
      context,
      now.find(
        (row) =>
          row.name === name && (row.state === 'fail' || row.state === 'stopped')
      ),
      {
        required,
        runs,
      }
    ),
    file: name,
    severity: 'Critical',
    summary: `required check ${name} was not red before the audit and fails now`,
  }));

  return {findings: addFindings(context, 'ci', raw), kind: 'new-failures'};
};

const waitOutPreAuditChecks = async (
  context: FlowContext,
  required: readonly string[]
): Promise<void> => {
  for (let attempt = 1; attempt <= WAIT_ATTEMPTS; attempt += 1) {
    const rows = readSettledRows(context, context.preAuditHead, required);

    if (rows === undefined) return;

    const running = required.filter(
      (name) => isUnfinished(rows, name) && !wasRed(rows, name)
    );

    if (running.length === 0) return;

    context.stage?.(CI_WAIT_STAGE);
    logEvent(context, {attempt, kind: 'pre-audit-ci-wait', running});
    // eslint-disable-next-line no-await-in-loop -- each read waits out the interval after the one before it
    await sleep(context, WAIT_INTERVAL_SECONDS * 1000);
  }
};

/**
 * Waits, once, for the required checks still running at the head the audit
 * started from, before the audit's first push. That push cancels them, and a
 * cancelled run is no verdict, so a failure already there would be blamed on
 * the audit.
 * At the bound the push goes ahead, and a cancelled check is blamed as before.
 */
export const settlePreAuditCi = async (context: FlowContext): Promise<void> => {
  if (context.state.isPreAuditCiSettled) return;

  context.state.isPreAuditCiSettled = true;

  const required = readRequiredNames(context);

  if (required === undefined) return;

  await timeStage(context, CI_WAIT_STAGE, async () =>
    waitOutPreAuditChecks(context, required)
  );
};

const waitOnce = async (context: FlowContext): Promise<CiWait> => {
  context.stage?.(CI_WAIT_STAGE);
  const waited = await context.effects.runAsync(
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
    {cwd: context.root, timeoutSeconds: WAIT_DEADLINE_SECONDS}
  );

  logEvent(context, {exitCode: waited.exitCode, kind: 'ci-wait'});

  if (waited.exitCode === 0) return {kind: 'green'};

  if (waited.exitCode === 2) {
    logEvent(context, {
      kind: 'ci-wait-refused',
      stderr: waited.stderr.trim().slice(-500),
    });

    throw unfinishedPark('the CI wait was refused');
  }

  if (waited.exitCode === 3) {
    throw new AuditStop(
      'parked',
      'the base branch conflicts with the pull request'
    );
  }
  if (waited.exitCode === 4) return classifyFailures(context);

  const isUnfinishedWait =
    waited.exitCode === 5 || waited.exitCode === TIMED_OUT_EXIT;

  // The script also exits 5 when the base branch requires nothing, where no
  // wait can prove CI green, and a rerun or another audit would end the same.
  if (isUnfinishedWait && readDeclaredNames(context)?.length === 0) {
    throw unfinishedPark(
      'the base branch requires no check, so CI cannot be shown to have passed: a repository admin runs /setup-gaia to register GAIA-Audit as a required check on the default branch, or adds it by hand on any other base branch, then the audit runs again'
    );
  }

  // The deadline's own exit is the same outcome as the script's bound.
  if (isUnfinishedWait) {
    return {kind: 'unfinished'};
  }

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

const waitWithRerun = async (context: FlowContext): Promise<CiResult> => {
  const first = await waitOnce(context);

  if (first.kind !== 'unfinished') return first;

  const required = readRequiredNames(context);
  const head = auditedCommit(context);
  const rerun =
    required === undefined ? undefined : (
      await rerunStuckChecks(context, {head, required})
    );

  if (rerun !== undefined && rerun.leftCancelled.length > 0) {
    throw unfinishedPark(
      `CI did not finish: rerun GitHub Actions run(s) ${rerun.leftCancelled.join(', ')}, which the audit cancelled but could not start again`
    );
  }

  const second = rerun?.isFinished === true ? await waitOnce(context) : first;

  if (second.kind === 'unfinished') throw unfinishedPark('CI did not finish');

  return second;
};

/**
 * Waits for CI after the last push. Checks still unfinished at the bound are
 * rerun once and waited for again. Parks when they do not finish then either,
 * and on a conflict, a closed pull request, a refusal or a base branch that
 * requires no check, where nothing is rerun.
 */
export const waitForCi = async (context: FlowContext): Promise<CiResult> =>
  timeStage(context, CI_WAIT_STAGE, async () => waitWithRerun(context));
