/**
 * The security test writer's calls within one fix: its first call, the
 * continuations of its session, and the restart for a writer that has no
 * session to continue.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import type {CallResult} from './model.js';
import {readPrompt} from './model.js';
import type {FlowContext} from './state.js';
import {callEditor} from './undo-work.js';

/** One writer: its opening prompt, its report file and its session id ('' for none). */
export type Writer = {opening: string; report: string; session: string};

type WriterCallSpec = {
  /** Set on a restart, itself a second try. */
  isFinalTry?: boolean;
  label: string;
  prompt: string;
  /** The writer's report file, undone with its edits before a second try. */
  report: string;
  step: string;
};

/** One writer call (`callEditor`), continuing `resume` when it names a session. */
export const callWriter = async (
  context: FlowContext,
  {isFinalTry, label, prompt, report, step}: WriterCallSpec,
  resume = ''
): Promise<CallResult> => {
  context.state.hasSecurityWork = true;

  return callEditor(
    context,
    {
      agent: 'security-test-writer',
      isFinalTry,
      kind: 'security-writer',
      label,
      prompt,
      resume: resume || undefined,
      step,
    },
    {
      folder: path.dirname(report),
      isSecurityWork: true,
      reportFile: report,
      title: 'security test writer',
    }
  );
};

// The machinery comes from the merge base, and a branch cut before the restart
// note shipped has none: its restart sends this shorter built-in note.
const restartNote = (context: FlowContext, report: string): string => {
  const file = path.join(
    context.machineryRoot,
    '.gaia/audit/prompts/security-writer-restart.md'
  );

  return context.effects.readFile(file) === undefined ?
      `The tree may already hold edits from an earlier call: keep every test and assertion that already existed, and write ${report} whole.`
    : readPrompt(context, 'security-writer-restart', {REPORT: report});
};

/**
 * Opens the writer again with its opening prompt, the restart note and
 * `followUp`: a call that started no session left nothing to continue. A
 * restart that starts none either abandons the fix. Returns the new session.
 */
export const restartWriter = async (
  context: FlowContext,
  writer: Writer,
  {
    followUp = '',
    label,
    step,
  }: Pick<WriterCallSpec, 'label' | 'step'> & {
    followUp?: string;
  }
): Promise<string> => {
  const result = await callWriter(context, {
    isFinalTry: true,
    label: `${label} (restart)`,
    prompt: [writer.opening, restartNote(context, writer.report), followUp]
      .filter((part) => part !== '')
      .join('\n'),
    report: writer.report,
    step: `${step}-restart`,
  });
  const {sessionId} = result.record;

  if (sessionId === '') {
    throw new FixAbandoned(
      'security writer: the restart started no session',
      'the security test writer started no session'
    );
  }

  return sessionId;
};

/**
 * Sends the writer one follow-up in its session; with no session, a restart
 * that carries the opening prompt before it. Returns the session it ran in.
 */
export const continueWriter = async (
  context: FlowContext,
  writer: Writer,
  spec: Pick<WriterCallSpec, 'label' | 'prompt' | 'step'>
): Promise<string> => {
  if (writer.session === '') {
    return restartWriter(context, writer, {
      followUp: spec.prompt,
      label: spec.label,
      step: spec.step,
    });
  }

  await callWriter(context, {...spec, report: writer.report}, writer.session);

  return writer.session;
};
