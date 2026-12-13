/**
 * The fixer's model calls: its first one, a restart when a call started no
 * session, and the continuations of its session.
 */
import path from 'node:path';
import type {FixSession} from './fix-session.js';
import type {CallResult} from './model.js';
import {readPrompt} from './model.js';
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

  return result;
};

// The prompts come from the merge base's copy, which can predate the restart
// note; a branch based there still restarts rather than stopping the audit.
const restartNote = ({context}: FixSession): string => {
  const file = path.join(
    context.machineryRoot,
    '.gaia/audit/prompts/fixer-restart.md'
  );

  return context.effects.readFile(file) === undefined ?
      'The tree may already hold edits from an earlier call: declare every changed path.'
    : readPrompt(context, 'fixer-restart', {});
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
  // A restart that writes no result must not be judged on an earlier call's.
  session.context.effects.run('rm', ['-f', '--', session.resultFile]);

  return callFixer(
    session,
    [session.fixerPrompt, restartNote(session), followUp].join('\n')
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
