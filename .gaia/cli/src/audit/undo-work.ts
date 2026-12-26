/**
 * A call that edits the working tree. The tree is put back before a second try
 * of one that was stopped or died halfway: what it left is neither judged nor
 * built on.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import {resetTree} from './fix-reset.js';
import {writeWorkingTree} from './fix-session.js';
import type {CallResult, CallSpec} from './model.js';
import {unfinishedPark} from './model.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {callStep, git} from './step-helpers.js';

type Editor = {
  /** Where the copy of the index goes. */
  folder: string;
  reportFile: string;
  /** What a person reads it is called. */
  title: string;
};

type StepSpec = Omit<CallSpec, 'deadlineSeconds' | 'prepareRetry' | 'shape'>;

// A continued session still remembers the edits it made before it ended.
const UNDONE_NOTE =
  'The call before this one ended before it finished, and every edit it made is undone: the files are as they were before it. Do all of the following from the start.';

const notUndone = (detail: string): FixAbandoned =>
  new FixAbandoned(
    `undo: the unfinished call's edits could not be undone: ${detail.trim().slice(-300)}`,
    'the edits of an unfinished call could not be undone'
  );

/**
 * Notes the working tree and `reportFile`, the call's own report outside the
 * tree, and returns what undoes the call: it restores both and gives the
 * prompt of the second try, with a note for a session that goes on (`resume`).
 */
const undoableCall = (
  context: FlowContext,
  {prompt, resume, step}: Pick<StepSpec, 'prompt' | 'resume' | 'step'>,
  {folder, reportFile}: Pick<Editor, 'folder' | 'reportFile'>
): (() => string) => {
  const {auditFolder, effects, state} = context;
  // A failure matters only once there is something to undo.
  const noted = writeWorkingTree(
    context,
    path.join(folder, `index-undo-${step}`)
  );
  const report = effects.readFile(reportFile);

  return () => {
    if ('error' in noted) throw notUndone(noted.error);

    // What is published names neither a file nor the folder, whose name can
    // hold a security test's file name.
    const isMoved = resetTree(context, {
      folder: path.join(auditFolder, 'calls', `${step}.left-files`),
      isFileNamed: false,
      isFolderNamed: false,
    });
    const note =
      "A call did not finish; the untracked files in the tree at that point were saved in the run's audit folder, where `events.jsonl` lists them.";

    if (isMoved && !state.tests.includes(note)) {
      state.tests.push(note);
    }

    // Its default mode also removes each tracked file the noted tree lacks.
    const restored = git(
      context,
      'restore',
      `--source=${noted.tree}`,
      '--worktree',
      '--',
      '.'
    );

    if (restored.exitCode !== 0) throw notUndone(restored.stderr);

    // The reset reports nothing and leaves a nested repository, so only the
    // tree itself says the call is undone.
    const undone = writeWorkingTree(
      context,
      path.join(folder, `index-undone-${step}`)
    );

    if ('error' in undone) throw notUndone(undone.error);

    if (undone.tree !== noted.tree) {
      throw notUndone('files the call left are still in the tree');
    }

    if (report === undefined) effects.run('rm', ['-f', '--', reportFile]);
    else effects.writeFile(reportFile, report);

    return resume === undefined ? prompt : `${UNDONE_NOTE}\n\n${prompt}`;
  };
};

/**
 * One call of an agent that edits the tree. One that runs out of time or dies
 * with no result is tried again on the tree it started from, unless
 * `isFinalTry`; after that, or when a second try leaves no session to go on
 * with, it abandons the fix. A call that resumes a session still has that one.
 * A call whose command may still be running is not tried again at all, and it
 * parks the run rather than the fix: any later call, gate or commit would share
 * the tree with that command.
 */
export const callEditor = async (
  context: FlowContext,
  spec: StepSpec,
  editor: Editor
): Promise<CallResult> => {
  const {title} = editor;
  const result = await callStep(context, {
    ...spec,
    prepareRetry: undoableCall(context, spec, editor),
    shape: 'agentWrite',
  });

  if (result.hasSurvivors === true) {
    logEvent(context, {
      detail: `${title}: a command ${spec.step} started may still be running`,
      kind: 'survivor-park',
      step: spec.step,
    });

    throw unfinishedPark(
      `a command the ${title} started may still be running; end it before you run the audit again`
    );
  }

  if (result.isTimedOut === true) {
    throw new FixAbandoned(
      `${title}: ${spec.step} ran out of time`,
      `the ${title} ran out of time`
    );
  }

  if (result.isCutOff === true) {
    throw new FixAbandoned(
      `${title}: ${spec.step} ended with no result`,
      `the ${title} ended with no result`
    );
  }

  if (
    result.isRetried === true &&
    spec.resume === undefined &&
    result.record.sessionId === ''
  ) {
    throw new FixAbandoned(
      `${title}: the second try of ${spec.step} started no session`,
      `the ${title} started no session`
    );
  }

  return result;
};
