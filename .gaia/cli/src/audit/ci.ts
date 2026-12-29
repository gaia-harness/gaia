/**
 * The audit's reads of CI: whether a run may start, what CI found on the head
 * it reviews, collected before its first fix, and the wait after its last push.
 * `ci-verdict.ts` judges what failed.
 */
import path from 'node:path';
import {AuditStop, unfinishedPark} from './audit-stop.js';
import type {CiSpan} from './ci-checks.js';
import {
  ciSpansOf,
  isAnyRowPending,
  isUnfinished,
  readRows,
  readSettledRows,
  stateOf,
} from './ci-checks.js';
import {
  AUDIT_STATUS,
  isNoneFailingNow,
  readNothingRequired,
  readRequiredNames,
} from './ci-required.js';
import {isStopped, rerunFailedChecks, rerunStuckChecks} from './ci-rerun.js';
import {
  failingOf,
  judgeFailures,
  readRedOnBase,
  rerunnableFailures,
  unnamedFailure,
  unreadable,
} from './ci-verdict.js';
import type {CiVerdict, FinishedChecks} from './ci-verdict.js';
import type {CiReadContext} from './ci-workflows.js';
import {TIMED_OUT_EXIT} from './effects.js';
import {isHeadMoved, leftHead} from './head-check.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';
import {GH_TIMEOUT_SECONDS, sleep} from './step-helpers.js';

export type CiResult =
  {findings: Finding[]; kind: 'new-failures'} | {kind: 'green'};

// 45 minutes bounds a full CI run with room for a queue, and a wait past it
// holds the whole audit open. The script sleeps between reads only, so
// (attempts - 1) intervals make up the bound.
const WAIT_BOUND_MINUTES = 45;
const WAIT_INTERVAL_SECONDS = 30;
const WAIT_ATTEMPTS = (WAIT_BOUND_MINUTES * 60) / WAIT_INTERVAL_SECONDS + 1;

// The script bounds its attempts but not a gh call hung inside one, so the
// whole wait gets a deadline: its sleeps plus room for the reads themselves.
const WAIT_DEADLINE_SECONDS = (WAIT_BOUND_MINUTES + 15) * 60;

const MERGEABLE_ATTEMPTS = 10;

const conflictPark = (): AuditStop =>
  new AuditStop('parked', 'the base branch conflicts with the pull request');

// Both waits take this stage name, so progress and the stage-time events show them as one stage.
export const CI_WAIT_STAGE = 'Waiting for CI';

export type StartChecks = {
  /** When CI ran on the head, if GitHub says. */
  ciBefore?: CiSpan[];
  /** Why the audit may not start. */
  problem?: string;
};

/**
 * Whether an audit may start on `head`, and when CI ran there. It may start
 * whatever its checks say, as long as they can be read: the run collects them
 * before its first fix. With `isEveryRowRequired`, for a start that waits for no
 * CI of its own, every required check must already have passed there.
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

  if (!isEveryRowRequired) {
    return {ciBefore: ciSpansOf(rows, required, context.effects.now())};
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
  const unstarted = required.find((name) => stateOf(rows, name) === 'pending');

  return unstarted === undefined ?
      {ciBefore: ciSpansOf(rows, required, context.effects.now())}
    : {
        problem: `required check ${unstarted} has no run on the head; start one there (workflow_dispatch where its workflow allows it) before an accepted park can end. If nothing can start it, an accept cannot end an audit of this pull request: delete .gaia/local/protected/audit/accept-${head}.json and run the audit again for a full audit`,
      };
};

// A stopped audit's flow is not cancelled, so a loop that went on would keep the
// process up.
const waitToReadAgain = async (context: FlowContext): Promise<void> => {
  await sleep(context, WAIT_INTERVAL_SECONDS * 1000);

  if (isStopped(context)) {
    throw new AuditStop('interrupted', 'the CI wait was stopped');
  }
};

/**
 * The commit's checks once every required one has finished: the wait script
 * stops at the first failure, and one fix takes them all. Undefined when the
 * bound ran out.
 */
const finishedChecks = async (
  context: FlowContext,
  head: string
): Promise<FinishedChecks | undefined> => {
  const required = readRequiredNames(context);

  if (required === undefined) throw unreadable();

  for (let attempt = 1; ; attempt += 1) {
    const rows = readRows(context, head, required);

    if (rows === undefined) throw unreadable();

    const isAnyPending = required.some((name) => isAnyRowPending(rows, name));

    if (!isAnyPending) return {required, rows};

    if (attempt >= WAIT_ATTEMPTS) return undefined;

    // eslint-disable-next-line no-await-in-loop -- each read waits out the interval after the one before it
    await waitToReadAgain(context);
  }
};

// Never HEAD itself: somebody may have moved it during the wait, and the checks
// there can be another pull request's.
const auditedCommit = ({
  preAuditHead,
  state,
}: Pick<FlowContext, 'preAuditHead' | 'state'>): string =>
  leftHead(state.fixes, preAuditHead);

// GitHub answers UNKNOWN while it recomputes, shortly after a push to the pull
// request or its base branch.
const requireMergeable = async (context: FlowContext): Promise<void> => {
  for (let attempt = 1; attempt <= MERGEABLE_ATTEMPTS; attempt += 1) {
    const read = context.effects.run(
      'gh',
      [
        'pr',
        'view',
        String(context.pr),
        '--json',
        'mergeable',
        '--jq',
        '.mergeable',
      ],
      {cwd: context.root, timeoutSeconds: GH_TIMEOUT_SECONDS}
    );
    const mergeable = read.exitCode === 0 ? read.stdout.trim() : '';

    if (mergeable === 'MERGEABLE') return;

    if (mergeable === 'CONFLICTING') throw conflictPark();

    if (attempt < MERGEABLE_ATTEMPTS) {
      // eslint-disable-next-line no-await-in-loop -- each read waits out the interval after the one before it
      await waitToReadAgain(context);
    }
  }

  throw unfinishedPark(
    'GitHub did not say whether the pull request conflicts with the base branch'
  );
};

// `nothing-required` where the base branch requires no check but could.
const waitOnce = async (
  context: FlowContext
): Promise<'failed' | 'green' | 'nothing-required' | 'unfinished'> => {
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

  if (waited.exitCode === 0) return 'green';

  if (waited.exitCode === 2) {
    logEvent(context, {
      kind: 'ci-wait-refused',
      stderr: waited.stderr.trim().slice(-500),
    });

    throw unfinishedPark('the CI wait was refused');
  }

  if (waited.exitCode === 3) throw conflictPark();

  if (waited.exitCode === 4) return 'failed';

  const isUnfinishedWait =
    waited.exitCode === 5 || waited.exitCode === TIMED_OUT_EXIT;

  // The script also exits 5 when the base branch requires nothing, where no
  // wait can prove CI green, and a rerun or another audit would end the same.
  const unrequired = isUnfinishedWait && readNothingRequired(context);

  // The script's bound can run out with GitHub never having judged the merge.
  if (unrequired === 'green') await requireMergeable(context);

  if (unrequired) return unrequired;

  // The deadline's own exit is the same outcome as the script's bound.
  if (isUnfinishedWait) return 'unfinished';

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

// Reruns what never finished. Parks when that gives no result either.
const rerunStuck = async (
  context: FlowContext,
  head: string
): Promise<void> => {
  const required = readRequiredNames(context);
  const rerun =
    required === undefined ? undefined : (
      await rerunStuckChecks(context, {head, required})
    );

  if (rerun !== undefined && rerun.leftCancelled.length > 0) {
    throw unfinishedPark(
      `CI did not finish: rerun GitHub Actions run(s) ${rerun.leftCancelled.join(', ')}, which the audit cancelled but could not start again`
    );
  }

  if (rerun?.isFinished !== true) throw unfinishedPark('CI did not finish');
};

// One failed read: `rerun` when CI is to be waited for again, `unfinished` when
// some check has not ended, else the verdict. `spent.failed` is set once the
// failed checks were asked to run again, and `spent.unnamed` once the wait was
// repeated for a failure that had gone by the time it was read.
const settleFailure = async (
  context: FlowContext,
  head: string,
  spent: {failed: boolean; unnamed: boolean}
): Promise<'rerun' | 'unfinished' | CiVerdict | {kind: 'green'}> => {
  const checks = await finishedChecks(context, head);

  if (checks === undefined) return 'unfinished';

  // The wait also fails on the GAIA-Audit status an earlier run left on the
  // commit, which is no CI check.
  if (failingOf(checks).length === 0) {
    // Reasons judged for an earlier commit say nothing of this one.
    context.state.ciNotOurs = [];

    const isNoneFailing = isNoneFailingNow(context);

    if (
      isNoneFailing === true &&
      stateOf(checks.rows, AUDIT_STATUS) === 'fail'
    ) {
      // The wait can fail on that status before GitHub has judged the merge.
      await requireMergeable(context);

      return {kind: 'green'};
    }

    // A person can rerun a flaky check while its siblings are still running,
    // and a read that does not tell is worth a second try.
    if (isNoneFailing !== false && !spent.unnamed) {
      spent.unnamed = true;

      return 'rerun';
    }

    throw unnamedFailure(isNoneFailing);
  }

  const redOnBase = readRedOnBase(context, checks.required);
  const failed = rerunnableFailures(checks, redOnBase);

  // A person's push to the branch makes a rerun of the commit before it pointless.
  if (!spent.failed && failed.length > 0 && !isHeadMoved(context)) {
    spent.failed = true;

    const rerun = await rerunFailedChecks(context, failed);

    if (rerun !== 'none') return rerun === 'finished' ? 'rerun' : rerun;
  }

  return judgeFailures(context, checks, redOnBase);
};

/**
 * Reads the required checks of `head` to their end, with at most one attempt to
 * restart those that never finished. Those that failed are rerun once, and may
 * be rerun once more after that attempt, whether or not it restarted a run.
 */
const readCi = async (
  context: FlowContext,
  head: string
): Promise<'nothing-required' | CiVerdict | {kind: 'green'}> => {
  const spent = {failed: false, stuck: false, unnamed: false};

  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- each wait follows the one before it
    const first = await waitOnce(context);
    let waited:
      | Awaited<ReturnType<typeof settleFailure>>
      | Awaited<ReturnType<typeof waitOnce>> = first;

    if (waited === 'green') {
      context.state.ciNotOurs = [];

      return {kind: 'green'};
    }

    if (waited === 'failed') {
      // eslint-disable-next-line no-await-in-loop -- as above
      waited = await settleFailure(context, head, spent);
    }

    if (waited === 'unfinished') {
      if (spent.stuck) throw unfinishedPark('CI did not finish');

      spent.stuck = true;
      // eslint-disable-next-line no-await-in-loop -- as above
      await rerunStuck(context, head);
      // A check that fails from here gets a rerun, even when no run was restarted.
      spent.failed = false;
    } else if (waited !== 'rerun') {
      return waited;
    }
  }
};

// The answer for a commit is kept, so a run that fixed nothing waits once.
const settledCi = async (
  context: FlowContext
): Promise<'nothing-required' | CiVerdict | {kind: 'green'}> => {
  const {state} = context;
  const head = auditedCommit(context);

  if (state.ciRead?.head === head) return state.ciRead.result;

  const result = await timeStage(context, CI_WAIT_STAGE, async () =>
    readCi(context, head)
  );

  if (result !== 'nothing-required') state.ciRead = {head, result};

  return result;
};

/**
 * What CI found on the head the run reviewed, for its first fix to take with
 * the review's findings. A fix pushed sooner would cancel the checks still
 * running there. It answers once per reviewed head, and only the first fix gets
 * the findings. A base branch that requires nothing has none to collect.
 */
export const collectCi = async (context: FlowContext): Promise<Finding[]> => {
  if (context.state.isCiCollected) return [];

  context.state.isCiCollected = true;

  const result = await settledCi(context);

  return result !== 'nothing-required' && result.kind === 'new-failures' ?
      result.findings
    : [];
};

/**
 * Waits for CI on the commit the run leaves. Parks when a check does not finish
 * after one rerun, fails for a reason the pull request did not cause or fails
 * without the audit being able to name it, and on a conflict, a closed pull
 * request, a refusal or a base branch that requires no check but could.
 */
export const waitForCi = async (context: FlowContext): Promise<CiResult> => {
  const result = await settledCi(context);

  if (result === 'nothing-required') {
    throw unfinishedPark(
      'the base branch requires no check, so CI cannot be shown to have passed: a repository admin runs /setup-gaia to register GAIA-Audit as a required check on the default branch, or adds it by hand on any other base branch, then the audit runs again'
    );
  }

  if (result.kind === 'not-ours') {
    throw new AuditStop(
      'parked',
      `required checks fail for a reason the pull request did not cause, so the audit did not fix them: ${context.state.ciNotOurs.join('; ')}. Fix the cause or rerun the checks, then run the audit again`
    );
  }

  return result;
};
