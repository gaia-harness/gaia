/** One audit run as its flow sees it, and the supervision that bounds it. */
import {AuditStop} from './audit-stop.js';
import type {Effects} from './effects.js';
import type {FindingThreads} from './finding-threads.js';
import type {ModelContext} from './model.js';
import type {AuditOptions, Preflight} from './preflight.js';
import type {AuditState, ModelCallRecord, StepCall} from './state.js';
import {killLiveChildren} from './supervise.js';

/** The audit's order and bound; it returns on clean and throws to stop. */
export type AuditFlow = (session: AuditSession) => Promise<void>;

/** One audit run as its flow sees it, after preflight. */
export type AuditSession = {
  /** One supervised model call, with its one retry (`callWithRetry`); each try's record joins `calls`. */
  call: StepCall;
  calls: ModelCallRecord[];
  /** The driver's effects, with each long step held in `model.children`. */
  effects: Effects;
  /** Set by the driver's signal: no further model call or long step may spawn. */
  isInterrupted: boolean;
  /** Set when the flow has ended: no further model call or long step may spawn. */
  isStopped: boolean;
  model: ModelContext;
  options: AuditOptions;
  /** Calls and long steps started and not yet settled, so a stop can wait them out. */
  pendingCalls: Set<Promise<unknown>>;
  preflight: Preflight;
  /** Announces a stage, with the model at work; a step with no model call (gates, the CI wait) names none. */
  stage: (name: string, model?: string) => void;
  /** Notes a step's start for GAIA's mod; the returned function notes its end. */
  startStep: (name: string) => () => void;
  state: AuditState;
  /** The run's own temp root, removed when the run ends unless `--keep-temp` or a hook script still runs in it. */
  temporaryRoot: string;
  /** The findings' review threads on the pull request. */
  threads: FindingThreads;
};

// Resolves on the flow's own end; rejects with an interrupting AuditStop the
// moment the driver gets SIGINT or SIGTERM. However the flow ends, a call it
// started and never awaited (a sibling of one that failed) may still be
// running: `session.call` and `session.effects.runAsync` stop spawning, every
// live child's group is killed, and the killed calls settle, so each joins
// `calls` before anything publishes. The flow itself is not cancelled.
export const runUntilSignal = async (
  session: AuditSession,
  flow: AuditFlow
): Promise<void> => {
  const handler: {remove?: () => void} = {};
  const interrupted = new Promise<never>((_resolve, reject) => {
    handler.remove = session.effects.onSignal((signal) => {
      session.isInterrupted = true;
      killLiveChildren(session.model, 'SIGKILL');
      reject(new AuditStop('interrupted', `the driver received ${signal}`));
    });
  });

  try {
    await Promise.race([flow(session), interrupted]);
  } finally {
    session.isStopped = true;
    handler.remove?.();
    // The signal handler already killed every group, and no call spawns
    // after it.
    if (!session.isInterrupted) killLiveChildren(session.model, 'SIGKILL');
    await Promise.allSettled(session.pendingCalls);

    // The interrupted flow goes on into its cleanup, such as undoing a fix, as
    // its killed calls settle: publishing waits for that to run.
    if (session.isInterrupted) {
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    }
  }
};

const refuseWhenStopped = (session: AuditSession): void => {
  if (session.isInterrupted) {
    throw new AuditStop('interrupted', 'the driver was interrupted');
  }

  if (session.isStopped) {
    throw new Error(
      'a model call or long step started after the audit flow ended'
    );
  }
};

/**
 * Starts a call or long step only while the flow runs. A killed one settles
 * into `pendingCalls` before anything publishes, and its result never reaches
 * the flow once the driver stopped.
 */
export const tracked = async <T>(
  session: AuditSession,
  start: () => Promise<T>
): Promise<T> => {
  refuseWhenStopped(session);

  const running = start();

  session.pendingCalls.add(running);

  try {
    const result = await running;

    refuseWhenStopped(session);

    return result;
  } finally {
    session.pendingCalls.delete(running);
  }
};
