/** How a run ends: what stopped its flow, as the exit code, verdict and reason it publishes. */
import {AuditStop} from './audit-stop.js';
import {isFindingsPark} from './discarded-test.js';
import {leftHead, movedHeadReason} from './head-check.js';
import {driverErrorReason} from './session-call.js';
import type {AuditSession} from './session.js';
import type {Finding, RecordVerdict} from './state.js';
import {appendEvent} from './state.js';
import {git} from './step-helpers.js';

export const EXIT = {
  clean: 0,
  driverFailure: 1,
  interrupted: 4,
  parked: 3,
  refused: 2,
  stopped: 5,
} as const;

/** What a run's summary carries over from its stop as it is. */
export type ParkMarks = Pick<
  Stop,
  'isOnFindings' | 'isReasonShown' | 'isUnfinishedOnly'
>;

export type Stop = {
  /** A driver error's raw message: for the local event and stderr only. */
  detail?: string;
  exitCode: number;
  /** See `findingsPark`. */
  isOnFindings?: boolean;
  /** See `AuditStop`. */
  isReasonShown?: boolean;
  /** See `AuditStop`. */
  isUnfinishedOnly?: boolean;
  /** That HEAD is not where the run left it, when it is not. */
  movedHeadNote?: string;
  reason: string;
  stopping: readonly Finding[];
  verdict: RecordVerdict;
};

export const stopFor = (error: unknown): Stop => {
  const message = error instanceof Error ? error.message : String(error);

  if (error instanceof AuditStop) {
    return {
      exitCode: EXIT[error.verdict],
      isOnFindings: isFindingsPark(error),
      isReasonShown: error.isReasonShown,
      isUnfinishedOnly: error.isUnfinishedOnly,
      reason: message,
      stopping: error.stopping,
      verdict: error.verdict,
    };
  }

  return {
    detail: message.slice(0, 1000),
    exitCode: EXIT.driverFailure,
    isUnfinishedOnly: true,
    reason: driverErrorReason(error),
    stopping: [],
    verdict: 'parked',
  };
};

// An interrupted CI wait ends before its own park can name these.
export const withLeftCancelled = (
  stop: Stop,
  {ciLeftCancelled = []}: Pick<AuditSession['state'], 'ciLeftCancelled'>
): Stop =>
  stop.verdict !== 'interrupted' || ciLeftCancelled.length === 0 ?
    stop
  : {
      ...stop,
      reason: `${stop.reason}; rerun GitHub Actions run(s) ${ciLeftCancelled.join(', ')}, which the audit cancelled and did not start again`,
    };

/** The head the run left, or HEAD itself when a signal ended it: that can land between the driver's own commit and its record. */
export const auditedHead = ({
  effects,
  isInterrupted,
  options,
  preflight,
  state,
}: AuditSession): string =>
  isInterrupted ?
    git({effects, root: options.root}, 'rev-parse', 'HEAD').stdout.trim()
  : leftHead(state.fixes, preflight.preAuditHead);

/**
 * `stop`, or its park when HEAD is not where the run left it, a clean verdict's
 * included. An interrupted run keeps its verdict, and one a signal ended is not
 * judged (`auditedHead`).
 */
export const withMovedHead = (
  {effects, isInterrupted, options, preflight, state}: AuditSession,
  stop: Stop
): Stop => {
  if (isInterrupted) return stop;

  const note = movedHeadReason(
    {branch: preflight.branch, effects, root: options.root},
    leftHead(state.fixes, preflight.preAuditHead)
  );

  if (note === undefined) return stop;

  appendEvent(effects, preflight.auditFolder, {kind: 'head-moved', note});

  // The reviews read `<base>...HEAD`, so HEAD may have moved before they ran:
  // this run must neither seed a later one nor let an accept skip the stages.
  state.reviewedHead = undefined;
  state.prReviewedHead = undefined;
  state.isEveryStageRun = false;

  return {
    ...stop,
    ...(stop.verdict === 'clean' && {
      exitCode: EXIT.parked,
      verdict: 'parked',
    }),
    isUnfinishedOnly: false,
    movedHeadNote: note,
    reason: [stop.reason, note].filter(Boolean).join('; '),
  };
};
