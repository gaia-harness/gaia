/** Whether an audit may start on a head, by what CI says there. */
import type {CiSpan} from './ci-checks.js';
import {
  ciSpansOf,
  isUnfinished,
  readSettledRows,
  stateOf,
} from './ci-checks.js';
import {readRequiredNames} from './ci-required.js';
import {describeStale, staleChecks} from './ci-stale.js';
import type {CiReadContext} from './ci-workflows.js';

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
    const stale = staleChecks(context, rows, [unfinished]);

    if (stale.length > 0) {
      return {
        problem: `${describeStale(stale)} when that has lasted some minutes, wait for the check to pass, then run the audit again`,
      };
    }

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
