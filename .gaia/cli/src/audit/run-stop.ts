/** How a run ends: what stopped its flow, as the exit code, verdict and reason it publishes. */
import {AuditStop} from './audit-stop.js';
import {leftHead, movedHeadReason} from './head-check.js';
import {driverErrorReason} from './session-call.js';
import type {AuditSession} from './session.js';
import type {Finding, RecordVerdict} from './state.js';
import {appendEvent} from './state.js';

export const EXIT = {
  clean: 0,
  driverFailure: 1,
  interrupted: 4,
  parked: 3,
  refused: 2,
} as const;

export type Stop = {
  /** A driver error's raw message: for the local event and stderr only. */
  detail?: string;
  exitCode: number;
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
export const auditedHead = (
  {isInterrupted, options, preflight, state}: AuditSession,
  effects: AuditSession['effects']
): string =>
  isInterrupted ?
    effects.run('git', ['-C', options.root, 'rev-parse', 'HEAD']).stdout.trim()
  : leftHead(state.fixes, preflight.preAuditHead);

/**
 * `stop`, or its park when HEAD is not where the run left it, a clean verdict's
 * included. An interrupted run keeps its verdict, and one a signal ended is not
 * judged (`auditedHead`).
 */
export const withMovedHead = (
  {isInterrupted, options, preflight, state}: AuditSession,
  effects: AuditSession['effects'],
  stop: Stop
): Stop => {
  const note =
    isInterrupted ? undefined : (
      movedHeadReason(
        {branch: preflight.branch, effects, root: options.root},
        leftHead(state.fixes, preflight.preAuditHead)
      )
    );

  if (note === undefined) return stop;

  appendEvent(effects, preflight.auditFolder, {kind: 'head-moved', note});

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
