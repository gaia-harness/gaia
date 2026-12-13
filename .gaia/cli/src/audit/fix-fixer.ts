/**
 * The fixer's calls within one fix: its first call, the continuations of its
 * session, and the restart for a fix that has no session to continue.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import type {FixSession} from './fix-session.js';
import type {CallResult} from './model.js';
import {readPrompt} from './model.js';
import {callStep} from './step-helpers.js';

/**
 * The cost-table name of fixer call `attempt` in fix round `round`: "Fix",
 * "Fix (second pass)", "Fix, round 2", "Fix (second pass, restart)".
 */
export const fixerLabel = (
  round: number,
  attempt: number,
  isRestart = false
): string => {
  const pass =
    attempt === 1 ? []
    : attempt === 2 ? ['second pass']
    : [`pass ${attempt}`];
  const notes = isRestart ? [...pass, 'restart'] : pass;
  const roundText = round > 1 ? `, round ${round}` : '';
  const noteText = notes.length > 0 ? ` (${notes.join(', ')})` : '';

  return `Fix${roundText}${noteText}`;
};

/** The fixer's first call, a continuation of its session, or a restart. */
export const callFixer = async (
  session: FixSession,
  prompt: string,
  {isRestart = false}: {isRestart?: boolean} = {}
): Promise<CallResult> => {
  session.attempts += 1;

  const result = await callStep(session.context, {
    kind: 'fixer',
    label: fixerLabel(session.round, session.attempts, isRestart),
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

// The machinery comes from the merge base, and a branch cut before the restart
// note shipped has none: its restart sends the round's prompt without it.
const restartNote = (session: FixSession): string => {
  const file = path.join(
    session.context.machineryRoot,
    '.gaia/audit/prompts/fixer-restart.md'
  );

  return session.context.effects.readFile(file) === undefined ?
      ''
    : readPrompt(session.context, 'fixer-restart', {
        SECURITY_PATHS: session.securityPaths.join(', ') || 'none',
      });
};

/**
 * Opens the fixer again with the round's prompt: a call that started no
 * session left nothing to continue. A restart that fails without one abandons
 * the fix, so a fixer that cannot start is not run again and again.
 */
export const restartFixer = async (
  session: FixSession,
  followUp = ''
): Promise<CallResult> => {
  const result = await callFixer(
    session,
    [session.fixerPrompt, restartNote(session), followUp].join('\n'),
    {isRestart: true}
  );

  if (!result.isOk && session.fixerSession === undefined) {
    throw new FixAbandoned(
      'fixer: the restart failed without a session',
      'the fixer started no session'
    );
  }

  return result;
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
