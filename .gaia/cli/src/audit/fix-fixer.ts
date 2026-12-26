/**
 * The fixer's calls within one fix: its first call, the continuations of its
 * session, and the restart for a fix that has no session to continue.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import type {FixSession} from './fix-session.js';
import {didSecurityWork} from './fix-session.js';
import type {CallResult} from './model.js';
import {readPrompt} from './model.js';
import {callEditor} from './undo-work.js';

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

/**
 * The fixer's first call, a continuation of its session, or a restart. Its
 * second try (`callEditor`) leaves the verifier's own retry unspent.
 */
export const callFixer = async (
  session: FixSession,
  prompt: string,
  {isRestart = false}: {isRestart?: boolean} = {}
): Promise<CallResult> => {
  session.attempts += 1;

  const resume = session.fixerSession;
  const result = await callEditor(
    session.context,
    {
      isFinalTry: isRestart,
      kind: 'fixer',
      label: fixerLabel(session.round, session.attempts, isRestart),
      model: 'sonnet',
      prompt,
      resume,
      step: `fixer-${session.round}-${session.attempts}`,
      tools: 'Read,Edit,Write,Bash,Grep,Glob',
    },
    {
      folder: session.folder,
      isSecurityWork: didSecurityWork(session),
      reportFile: session.resultFile,
      title: 'fixer',
    }
  );

  if (resume === undefined && result.record.sessionId !== '') {
    session.fixerSession = result.record.sessionId;
  }

  return result;
};

// The machinery comes from the merge base, and a branch cut before the restart
// note shipped has none: its restart sends this shorter built-in note.
const restartNote = (session: FixSession): string => {
  const securityPaths = session.securityPaths.join(', ') || 'none';
  const file = path.join(
    session.context.machineryRoot,
    '.gaia/audit/prompts/fixer-restart.md'
  );

  return session.context.effects.readFile(file) === undefined ?
      `The tree may already hold edits from an earlier call: declare in your result every path an earlier call changed as well as every path you change. Never edit or declare these security test files: ${securityPaths}`
    : readPrompt(session.context, 'fixer-restart', {
        SECURITY_PATHS: securityPaths,
      });
};

/**
 * Opens the fixer again with the round's prompt: a call that started no
 * session left nothing to continue. A restart that starts none either abandons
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

  if (session.fixerSession === undefined) {
    throw new FixAbandoned(
      'fixer: the restart started no session',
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

  if (session.fixerSession !== undefined) return callFixer(session, prompt);

  // The idle follow-up says no file changed, which contradicts the restart
  // note's warning of earlier edits: a restart sends the round's prompt and note alone.
  return restartFixer(session, name === 'fixer-idle' ? '' : prompt);
};
