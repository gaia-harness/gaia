/**
 * The audit's reads of CI: what CI found on the head it reviews, collected
 * before its first fix, and the wait after its last push.
 * `ci-verdict.ts` judges what failed.
 */
import path from 'node:path';
import {AuditStop, unfinishedPark} from './audit-stop.js';
import {isAnyRowPending, readRows, stateOf} from './ci-checks.js';
import {
  AUDIT_STATUS,
  isNoneFailingNow,
  readNothingRequired,
  readRequiredNames,
} from './ci-required.js';
import {isStopped, rerunFailedChecks, rerunStuckChecks} from './ci-rerun.js';
import {settleStale, watchStale} from './ci-stale.js';
import type {StaleReruns} from './ci-stale.js';
import {
  failingOf,
  judgeFailures,
  readRedOnBase,
  rerunnableFailures,
  unnamedFailure,
  unreadable,
} from './ci-verdict.js';
import type {CiVerdict, FinishedChecks} from './ci-verdict.js';
import {TIMED_OUT_EXIT} from './effects.js';
import {isHeadMoved, leftHead} from './head-check.js';
import {timeStep} from './progress-file.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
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
 * bound ran out. A stale check has its job started again (`watchStale`).
 */
const finishedChecks = async (
  context: FlowContext,
  head: string,
  reruns: StaleReruns
): Promise<FinishedChecks | undefined> => {
  const required = readRequiredNames(context);

  if (required === undefined) throw unreadable();

  const settleRows = watchStale(context, {
    intervalSeconds: WAIT_INTERVAL_SECONDS,
    required,
    reruns,
  });

  for (let attempt = 1; ; attempt += 1) {
    const rows = readRows(context, head, required);

    if (rows === undefined) throw unreadable();

    const isAnyPending = required.some((name) => isAnyRowPending(rows, name));

    if (!isAnyPending) return {required, rows};

    if (attempt >= WAIT_ATTEMPTS) return undefined;

    if (settleRows(rows)) context.stage?.(CI_WAIT_STAGE);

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
): Promise<
  'failed' | 'green' | 'nothing-required' | 'stale' | 'unfinished'
> => {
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

  if (waited.exitCode === 7) return 'stale';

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

type Spent = {
  /** The failed checks were asked to run again. */
  failed: boolean;
  stale: StaleReruns;
  /** The checks that never finished were restarted. */
  stuck: boolean;
  /** The wait was repeated for a failure that had gone by the time it was read. */
  unnamed: boolean;
};

// One failed read: `rerun` when CI is to be waited for again, `unfinished` when
// some check has not ended, else the verdict.
const settleFailure = async (
  context: FlowContext,
  head: string,
  spent: Spent
): Promise<'rerun' | 'unfinished' | CiVerdict | {kind: 'green'}> => {
  const checks = await finishedChecks(context, head, spent.stale);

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
 * be rerun once more after that attempt, whether or not it restarted a run. A
 * stale check has its job started again once.
 */
const readCi = async (
  context: FlowContext,
  head: string
): Promise<'nothing-required' | CiVerdict | {kind: 'green'}> => {
  const spent: Spent = {
    failed: false,
    stale: {isReread: false, names: new Set()},
    stuck: false,
    unnamed: false,
  };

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
    } else if (waited === 'stale') {
      // eslint-disable-next-line no-await-in-loop -- as above
      await settleStale(context, head, spent.stale);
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

  const result = await timeStep(context, CI_WAIT_STAGE, async () =>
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
