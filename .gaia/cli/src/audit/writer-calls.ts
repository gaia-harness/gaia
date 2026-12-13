/**
 * The security writer's model calls: its opening one, the resend of one that
 * started no session, the refusal retry and the gate repair, each checked for
 * lost tests.
 */
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {restoreFromTree, workingTreeId} from './fix-session.js';
import type {FixSession} from './fix-session.js';
import {restartNote} from './fixer-calls.js';
import {runBoundedAsync} from './gate.js';
import {readPrompt} from './model.js';
import type {FlowContext} from './state.js';
import {timeStage} from './state.js';
import {callStep, git} from './step-helpers.js';

/** A writer's opening prompt and its session id, `''` while it has none. */
export type Writer = {prompt: string; session: string};

const WRITER_CHECK_TIMEOUT_SECONDS = 600;

/**
 * The lost-test check alone on what changed since `snapshot`, literals
 * masked and with no license: a writer may never remove a test.
 */
const checkWriterDelta = async (
  session: FixSession,
  snapshot: string
): Promise<{errors: string; isPassing: boolean}> => {
  const result = await timeStage(session.context, 'Fix verifier', async () =>
    runBoundedAsync(session.context, WRITER_CHECK_TIMEOUT_SECONDS, [
      'bash',
      session.verifierScript,
      'check',
      '--root',
      session.context.root,
      '--writer-snapshot',
      snapshot,
    ])
  );

  return {
    errors: `${result.stderr}${result.stdout}`.trim(),
    isPassing: result.exitCode === 0,
  };
};

/** The paths that differ between `snapshot` and the working tree now. */
const changedSince = (
  session: FixSession,
  snapshot: string,
  name: string
): string[] => {
  const now = workingTreeId(session, name);

  return splitZStream(
    git(
      session.context,
      ...gitZArgs('diff-tree', [
        '-r',
        '--name-only',
        '--no-renames',
        snapshot,
        now,
      ])
    ).stdout
  );
};

// A writer call that started no session left nothing to continue, so its
// follow-up goes out behind the writer's own prompt and a note that the tree
// may hold that call's edits.
const writerContinuation = (
  context: FlowContext,
  writer: Writer,
  followUp: string
): {prompt: string; resume: string | undefined} => {
  if (writer.session !== '') {
    return {prompt: followUp, resume: writer.session};
  }

  const note = restartNote(
    context,
    'security-writer-restart',
    'The tree may already hold edits from an earlier call: do not write them a second time. When the message below names one file to repair, edit only that file and write no report.'
  );

  return {
    prompt: [writer.prompt, note, followUp].join('\n'),
    resume: undefined,
  };
};

/**
 * Runs one writer until its delta passes or its one refusal retry is spent. A
 * refused delta is reverted; an accepted one is recorded as the writer's.
 */
export const callWriter = async (
  session: FixSession,
  {
    index,
    prompt,
    readReportCount,
    report,
    snapshot,
  }: {
    index: number;
    prompt: string;
    readReportCount: () => number;
    report: string;
    snapshot: string;
  }
): Promise<{isAccepted: boolean; writer: Writer}> => {
  const step = `security-${session.round}-${index}`;
  const label = `Security tests ${index}`;
  const shared = {
    agent: 'security-test-writer',
    kind: 'security-writer',
    shape: 'agentWrite',
  } as const;
  const first = await callStep(session.context, {
    ...shared,
    label,
    prompt,
    step,
  });
  const writer = {prompt, session: first.record.sessionId};
  let delta = await checkWriterDelta(session, snapshot);

  // A call that failed before it started a session or reported anything is
  // sent once more; a refused delta is retried below instead.
  if (
    delta.isPassing &&
    !first.isOk &&
    writer.session === '' &&
    readReportCount() === 0
  ) {
    const resent = await callStep(session.context, {
      ...shared,
      label: `${label} (restart)`,
      ...writerContinuation(session.context, writer, ''),
      step: `${step}-restart`,
    });

    writer.session = resent.record.sessionId;
    delta = await checkWriterDelta(session, snapshot);
  }

  if (!delta.isPassing) {
    const retry = await callStep(session.context, {
      ...shared,
      label: `${label} (retry)`,
      ...writerContinuation(
        session.context,
        writer,
        readPrompt(session.context, 'security-writer-refused', {
          ERRORS: delta.errors,
          REPORT: report,
        })
      ),
      step: `${step}-retry`,
    });

    writer.session ||= retry.record.sessionId;
    delta = await checkWriterDelta(session, snapshot);
  }

  const changed = changedSince(session, snapshot, `writer-${index}-after`);

  if (delta.isPassing) {
    for (const file of changed) session.writerPaths.add(file);
  } else {
    for (const file of changed) restoreFromTree(session, snapshot, file);
  }

  return {isAccepted: delta.isPassing, writer};
};

/**
 * Sends a gate failure in a writer's own test back to that writer and checks
 * the edit; false when the edit is refused.
 */
export const callWriterRepair = async (
  session: FixSession,
  writer: Writer,
  {
    failedStep,
    file,
    logFile,
  }: {failedStep: string; file: string; logFile: string}
): Promise<boolean> => {
  const before = workingTreeId(session, `writer-gate-${session.attempts}`);

  const repair = await callStep(session.context, {
    agent: 'security-test-writer',
    kind: 'security-writer',
    label: 'Security test check',
    ...writerContinuation(
      session.context,
      writer,
      readPrompt(session.context, 'security-writer-gate', {
        FILE: file,
        LOG: logFile,
        STEP: failedStep,
      })
    ),
    shape: 'agentWrite',
    // The failed step and the whole path: one fix can repair a file at two
    // gate steps, and two folders can hold the same file name. Encoded, not
    // flattened: `a/b_c` and `a_b/c` must not share a name.
    step: `security-${session.round}-gate-${session.attempts}-${failedStep}-${encodeURIComponent(file)}`,
  });

  writer.session ||= repair.record.sessionId;

  const delta = await checkWriterDelta(session, before);

  if (delta.isPassing) {
    for (const changed of changedSince(session, before, 'writer-gate-after')) {
      session.writerPaths.add(changed);
    }
  }

  return delta.isPassing;
};
