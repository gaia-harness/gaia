/** One model call of an audit run, with its one retry, and how an unexpected error is named. */
import {callWithRetry, createReadingGroup} from './call-retry.js';
import type {ReadingGroup} from './call-retry.js';
import {recordedModel, shownModel} from './model-name.js';
import type {CallResult, CallSpec} from './model.js';
import {callModel, deadlineSecondsFor} from './model.js';
import {stageOf} from './progress.js';
import type {AuditSession} from './session.js';
import {tracked} from './session.js';
import {snapshotTree} from './tree-check.js';

// The record, summary and status publish the reason, and a driver error's
// message carries raw command output. Its class says what kind it was; one that
// does not look like a name is left out.
export const driverErrorReason = (error: unknown): string => {
  const {code, name} =
    error instanceof Error ?
      (error as NodeJS.ErrnoException)
    : {code: undefined, name: typeof error};
  const errorClass = [name, code]
    .filter((part) => typeof part === 'string' && /^\w{1,40}$/u.test(part))
    .join(' ');

  return `driver error: ${errorClass || 'unknown'}, details recorded locally`;
};

// One per run. A PR reviewer writes its report, so it is no reading call and a
// call that waits on it beside it cannot deadlock the group.
const readingGroups = new WeakMap<AuditSession, ReadingGroup>();

const readingGroupOf = (session: AuditSession): ReadingGroup => {
  const group = readingGroups.get(session) ?? createReadingGroup();

  readingGroups.set(session, group);

  return group;
};

/** Runs `spec` while the session runs, each try under its kind's deadline and shown as its stage. */
export const callInSession = async (
  session: AuditSession,
  spec: Omit<CallSpec, 'deadlineSeconds'>
): Promise<CallResult> => {
  const {auditFolder, effects, root} = session.model;
  // Taken once: a call beside this one, such as the test suite, may have files
  // of its own in the tree when the second try starts.
  const treeBefore =
    spec.shape === 'agentWrite' ?
      undefined
    : (spec.treeBefore ??
      spec.beside?.treeBefore ??
      snapshotTree(effects, root));

  return callWithRetry(
    {
      auditFolder,
      effects,
      group: spec.shape === 'agentWrite' ? undefined : readingGroupOf(session),
      isStopped: () => session.isStopped || session.isInterrupted,
      track: async (wait) => tracked(session, wait),
    },
    {...spec, treeBefore},
    async (attempt) => {
      session.stage(
        stageOf(attempt.label),
        shownModel(session.model, recordedModel(attempt))
      );

      const endStep = session.startStep(stageOf(attempt.label));

      try {
        return await tracked(session, async () =>
          callModel(session.model, {
            ...attempt,
            deadlineSeconds: deadlineSecondsFor(attempt.kind),
          })
        );
      } finally {
        endStep();
      }
    }
  );
};
