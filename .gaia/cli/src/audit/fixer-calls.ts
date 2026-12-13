/**
 * The fixer's model calls: its first one, a restart when a call started no
 * session, and the continuations of its session.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import type {FixSession} from './fix-session.js';
import type {CallResult} from './model.js';
import {readPrompt} from './model.js';
import {carryResult, readResultRecord} from './result-carry.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {callStep} from './step-helpers.js';

/**
 * The cost-table name of fixer call `attempt` in fix round `round`: "Fix",
 * "Fix (second pass)", "Fix, round 2".
 */
export const fixerLabel = (round: number, attempt: number): string => {
  const pass =
    attempt === 1 ? ''
    : attempt === 2 ? ' (second pass)'
    : ` (pass ${attempt})`;
  const roundText = round > 1 ? `, round ${round}` : '';

  return `Fix${roundText}${pass}`;
};

/** The fixer's first call, or a continuation of its session. */
export const callFixer = async (
  session: FixSession,
  prompt: string
): Promise<CallResult> => {
  session.attempts += 1;

  const result = await callStep(session.context, {
    kind: 'fixer',
    label: fixerLabel(session.round, session.attempts),
    model: 'sonnet',
    prompt,
    resume: session.fixerSession,
    shape: 'agentWrite',
    step: `fixer-${session.round}-${session.attempts}`,
    tools: 'Read,Edit,Write,Bash,Grep,Glob',
  });

  if (session.fixerSession === undefined && result.record.sessionId !== '') {
    session.fixerSession = result.record.sessionId;
  }

  if (session.carriedResult !== undefined) {
    carryResult(session, session.carriedResult);
  }

  if (result.isOk) session.keptResult = readResultRecord(session);

  return result;
};

// The prompts come from the merge base's copy, which can predate a restart
// note; a branch based there still restarts rather than stopping the audit.
export const restartNote = (
  context: FlowContext,
  name: string,
  fallback: string
): string => {
  const file = path.join(
    context.machineryRoot,
    `.gaia/audit/prompts/${name}.md`
  );

  return context.effects.readFile(file) === undefined ?
      fallback
    : readPrompt(context, name, {});
};

/**
 * Opens the fixer again with the round's prompt: a call that started no
 * session left nothing to continue.
 */
export const restartFixer = async (
  session: FixSession,
  followUp = ''
): Promise<CallResult> => {
  logEvent(session.context, {kind: 'fixer-restart', round: session.round});
  // A restart that writes no result must not be judged on a failed call's; a
  // successful call's entries are carried into the restarted call's result.
  session.carriedResult = session.keptResult;
  session.context.effects.run('rm', ['-f', '--', session.resultFile]);

  if (session.context.effects.readFile(session.resultFile) !== undefined) {
    const reason = "could not remove an earlier fixer call's result";

    throw new FixAbandoned(reason, reason);
  }

  const note = restartNote(
    session.context,
    'fixer-restart',
    'The tree may already hold edits from an earlier call: declare every changed path.'
  );

  // The tree also lists the security writer's files by now, which the note
  // above would have the fixer declare as its own.
  const writerFiles = [
    ...new Set([...session.securityPaths, ...session.writerPaths]),
  ];
  const writerNote =
    writerFiles.length === 0 ?
      []
    : [
        `The security writer wrote these, not an earlier fixer call: do not edit or declare them: ${writerFiles.join(', ')}`,
      ];
  // A gate failure in a helper comes to the fixer, not to the writer.
  const helpers = writerFiles.filter(
    (file) => !session.securityPaths.includes(file)
  );
  const helperNote =
    helpers.length === 0 ?
      []
    : [
        `Of those, the writer did not report these as tests: ${helpers.join(', ')}. When the message below asks you to repair a failure in one, edit it, and still do not declare it.`,
      ];

  return callFixer(
    session,
    [session.fixerPrompt, note, ...writerNote, ...helperNote, followUp].join(
      '\n'
    )
  );
};

/** Sends the fixer one continuation from a prompt file. */
export const continueFixer = async (
  session: FixSession,
  name: string,
  values: Readonly<Record<string, string>>
): Promise<CallResult> => {
  const prompt = readPrompt(session.context, name, {
    RESULT: session.resultFile,
    ...values,
  });

  return session.fixerSession === undefined ?
      restartFixer(session, prompt)
    : callFixer(session, prompt);
};
