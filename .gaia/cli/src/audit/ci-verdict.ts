/**
 * What the required checks that failed on a commit mean: a finding for each the
 * pull request caused, and a reason for each it did not. It did not cause a
 * check that also fails on the base branch, nor one the CI service broke.
 */
import {AuditStop} from './audit-stop.js';
import type {CheckRow} from './ci-checks.js';
import {
  readRows,
  runIdOf,
  stateOf,
  stopCancelledLegs,
  wasRed,
} from './ci-checks.js';
import {gatheredBy, tailPerJob} from './ci-log-tail.js';
import {readBaseBranch} from './ci-required.js';
import {isRequiredWorkflow} from './ci-workflows.js';
import {isHeadMoved} from './head-check.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {GH_TIMEOUT_SECONDS} from './step-helpers.js';

/** `not-ours` when every failure is one the pull request did not cause. */
export type CiVerdict =
  {findings: Finding[]; kind: 'new-failures'} | {kind: 'not-ours'};

/** The required checks of one commit, all finished. */
export type FinishedChecks = {
  required: readonly string[];
  rows: readonly CheckRow[];
};

/**
 * How many of a run's fixes may take a required check red on a commit the audit
 * pushed. A fix of one red on the pull request's own head is not counted, nor is
 * the first fix, which takes what `collectCi` found.
 */
export const MAXIMUM_CI_FIXES = 2;

export const unreadable = (): AuditStop =>
  new AuditStop('parked', 'CI failed and its checks could not be read');

/** The wait failed and no check of the commit shows why. */
export const unnamedFailure = (isNoneFailing: boolean | undefined): AuditStop =>
  new AuditStop(
    'parked',
    isNoneFailing === undefined ?
      'gh could not be read to tell whether a required check is failing; run the audit again'
    : 'a required check failed that the audit could not name. Find it with gh pr checks, fix the cause or rerun it, then run the audit again'
  );

/** The `required` checks that failed on the base branch when each last finished there. */
export const readRedOnBase = (
  context: FlowContext,
  required: readonly string[]
): ReadonlySet<string> => {
  const branch = readBaseBranch(context);

  if (branch === undefined) throw unreadable();

  // The tip's own checks are often still running after a merge, so a check with
  // no result there is judged by the commit the pull request starts from.
  const commits = [`heads/${branch}`, context.base].map((commit) => {
    const rows = readRows(context, commit, required);
    const read = rows && stopCancelledLegs(context, rows, required);

    if (read === undefined) throw unreadable();

    // A job its condition skipped never ran, so it says nothing of the commit.
    return read.filter((row) => row.isSkipped !== true);
  });

  return new Set(
    required.filter((name) => {
      const judging = commits.find((rows) =>
        rows.some(
          (row) =>
            row.name === name && (row.state === 'fail' || row.state === 'pass')
        )
      );

      return judging !== undefined && wasRed(judging, name);
    })
  );
};

type RunRead = {jobs: string; log: string};

// Checks from one workflow run share its log and jobs, so each run is read once.
const readRun = (
  context: FlowContext,
  runs: Map<string, RunRead>,
  runId: string
): RunRead => {
  const view = (...query: string[]): string =>
    context.effects.run('gh', ['run', 'view', runId, ...query], {
      cwd: context.root,
      timeoutSeconds: GH_TIMEOUT_SECONDS,
    }).stdout;
  const run = runs.get(runId) ?? {
    jobs: view(
      '--json',
      'jobs',
      '--jq',
      '.jobs[] | [.name, .startedAt, .completedAt, .conclusion, ([.steps[]? | select(.conclusion == "failure")] | length)] | @tsv'
    ),
    log: view('--log-failed'),
  };

  runs.set(runId, run);

  return run;
};

const failureLogTail = (
  {jobs, log}: RunRead,
  row: CheckRow,
  required: readonly string[]
): string => {
  const tail = tailPerJob(log.trimEnd().split('\n'), {
    isGathered: gatheredBy(jobs, row.name, required),
    ownJob: row.name,
  }).join('\n');

  return tail === '' ? `the failed job's log is empty (${row.url})` : tail;
};

// A job whose runner was lost fails with no failed step. A job that gathers
// others fails in a step of its own, so the ones it gathers decide for it.
const isServiceFailure = (
  {jobs}: RunRead,
  name: string,
  required: readonly string[]
): boolean => {
  const isGathered = gatheredBy(jobs, name, required);
  const failed = jobs
    .split('\n')
    .map((line) => {
      const cells = line.split('\t');

      return {
        conclusion: cells[3] ?? '',
        failedSteps: cells[4] ?? '',
        job: cells[0] ?? '',
      };
    })
    .filter(
      ({conclusion}) => conclusion === 'cancelled' || conclusion === 'failure'
    );
  const gathered = failed.filter(({job}) => job !== name && isGathered(job));
  const causes =
    gathered.length > 0 ? gathered : failed.filter(({job}) => job === name);

  return (
    causes.length > 0 &&
    causes.every(
      ({conclusion, failedSteps}) =>
        conclusion === 'failure' && failedSteps === '0'
    )
  );
};

// Once HEAD has moved, a person's push may have cancelled the checks on the
// commit the run left, which is no verdict on it. Until then a cancelled check
// counts as failed.
const withoutCancelled = (
  context: FlowContext,
  {required, rows}: FinishedChecks
): readonly CheckRow[] => {
  if (!isHeadMoved(context)) return rows;

  const read = stopCancelledLegs(context, rows, required);

  if (read === undefined) throw unreadable();

  return read.filter(({state}) => state !== 'stopped');
};

export const failingOf = ({required, rows}: FinishedChecks): string[] =>
  required.filter((name) => stateOf(rows, name) === 'fail');

// The next fixer sees only its own briefing, so it learns here that an earlier
// one missed. `ciRead` still holds the read before this one, and a check it
// shows green has passed since that fix, so something later broke it.
const uncuredNote = ({state}: FlowContext, name: string): string => {
  const last = state.ciRead?.result;
  const hasPassedSince =
    last?.kind === 'green' ||
    (last?.kind === 'new-failures' &&
      !last.findings.some(({file}) => file === name));

  return (
      !hasPassedSince &&
        state.findings.some(
          ({file, fixCommit, outcome, source}) =>
            source === 'ci' &&
            file === name &&
            // A re-report reopens a finding and keeps the commit that took it.
            (outcome === 'fixed' ||
              (outcome === 'open' && fixCommit !== undefined))
        )
    ) ?
      'An earlier fix of this audit was to repair this check, and it still fails. Find what that fix missed. The new failure:\n'
    : '';
};

/**
 * Judges the failed checks of a commit. `redOnBase` holds the ones that also
 * fail on the base branch.
 */
export const judgeFailures = (
  context: FlowContext,
  checks: FinishedChecks,
  redOnBase: ReadonlySet<string>
): CiVerdict => {
  const {required} = checks;
  const rows = withoutCancelled(context, checks);
  const failing = failingOf({required, rows});

  // Nobody saw these pass, so the run must not end clean even if HEAD moves back.
  if (failing.length === 0) {
    throw new AuditStop(
      'parked',
      'required CI checks were cancelled or gave no verdict on the commit the audit left'
    );
  }

  const runs = new Map<string, RunRead>();
  const blamed: {log: string; name: string}[] = [];
  const notOurs: string[] = [];

  for (const name of failing) {
    const row = rows.find(
      (candidate) =>
        candidate.name === name &&
        (candidate.state === 'fail' || candidate.state === 'stopped')
    );
    const runId = runIdOf(row?.url ?? '');

    if (redOnBase.has(name)) {
      notOurs.push(`${name}: it also fails on the base branch`);
    } else if (row === undefined || runId === undefined) {
      blamed.push({
        log: `no job log is available for this check (${row?.url ?? 'no link'})`,
        name,
      });
    } else {
      const run = readRun(context, runs, runId);
      // Every failed job of a workflow counts, also one named like a required
      // check, whose own finding may read another run.
      const ownFindings = isRequiredWorkflow(name) ? [] : required;

      if (isServiceFailure(run, name, ownFindings)) {
        notOurs.push(`${name}: the CI service broke before a step failed`);
      } else {
        blamed.push({log: failureLogTail(run, row, ownFindings), name});
      }
    }
  }

  context.state.ciNotOurs = notOurs;
  logEvent(context, {
    blamed: blamed.map(({name}) => name),
    kind: 'ci',
    notOurs,
  });

  if (blamed.length === 0) return {kind: 'not-ours'};

  return {
    findings: addFindings(
      context,
      'ci',
      blamed.map(({log, name}) => ({
        category: 'ci',
        failure_scenario: `${uncuredNote(context, name)}${log}`,
        file: name,
        severity: 'Critical',
        summary: `required check ${name} fails, and does not fail on the base branch`,
      }))
    ),
    kind: 'new-failures',
  };
};

/** The failed checks one rerun could still turn green. */
export const rerunnableFailures = (
  checks: FinishedChecks,
  redOnBase: ReadonlySet<string>
): CheckRow[] => {
  const names = new Set(
    failingOf(checks).filter((name) => !redOnBase.has(name))
  );

  return checks.rows.filter(
    ({name, state}) =>
      names.has(name) && (state === 'fail' || state === 'stopped')
  );
};
