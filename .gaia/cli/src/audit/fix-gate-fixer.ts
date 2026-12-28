/** The fixer's repair of one failing gate step, checked by the fix verifier. */
import {FixAbandoned} from './fix-abandoned.js';
import {droppedNote} from './fix-drop.js';
import {lengthNote} from './fix-exempt.js';
import {continueFixer} from './fix-fixer.js';
import type {FixSession} from './fix-session.js';
import {declaredPaths, trackedChanges} from './fix-session.js';
import {
  beforeRepair,
  recordUndone,
  settleUndone,
  standingFixes,
} from './fix-undo.js';
import type {BeforeRepair} from './fix-undo.js';
import {verifyWithRetry} from './fix-verify.js';
import {hasPrompt} from './prompt-parts.js';

/** The step name a line-limit failure is sent to the fixer under (`.gaia/audit/prompts/maintainer-fixer-line-limit.md`). */
export const LINE_LIMIT_STEP_NAME = 'line-limit';

const UNDO_PROMPT = 'fixer-gate-undo';

/** Whether the fixer can still be asked, once, to undo the fix that fails the gate: never for a round of one fix, which the abandon takes back whole. */
export const canAskUndo = (session: FixSession): boolean =>
  session.isUndoAsked !== true &&
  standingFixes(session).length > 1 &&
  hasPrompt(session.context, UNDO_PROMPT);

// The verifier's refusal of a repair that also undid a fix names the undone
// findings, so the round can run again without them.
const refusalAfterUndo = (
  session: FixSession,
  {entries}: BeforeRepair,
  error: unknown
): unknown => {
  if (!(error instanceof FixAbandoned)) return error;

  const {undoneIds} = recordUndone(session, entries);
  const named =
    error.guard?.kind === 'undone-fix' ? error.guard.findingIds : [];

  return undoneIds.length === 0 ?
      error
    : new FixAbandoned(error.message, error.shownReason, {
        findingIds: [...new Set([...named, ...undoneIds])],
        kind: 'undone-fix',
      });
};

/**
 * Sends the fixer the failing `step`, its log and any `note`, then verifies its
 * result; a refusal past the verifier's one retry abandons the fix. With
 * `isUndoOnly` it may only undo the fix that broke the step.
 */
export const repairByFixer = async (
  session: FixSession,
  {
    isUndoOnly = false,
    logFile,
    note = '',
    step,
  }: {isUndoOnly?: boolean; logFile: string; note?: string; step: string}
): Promise<void> => {
  const declared = declaredPaths(session);
  // The gate's own edits (an autofix, a rebuilt bundle) are in the tree
  // undeclared, so the verifier is told of them.
  const undeclared = trackedChanges(session.context).filter(
    (file) => !declared.includes(file)
  );
  const isSplitting = step === LINE_LIMIT_STEP_NAME;
  const dropped = `${droppedNote(session)}${lengthNote(session, {isSplitting})}`;
  const before = beforeRepair(session);

  await continueFixer(session, isUndoOnly ? UNDO_PROMPT : 'fixer-gate', {
    DROPPED: `${dropped}${note}`,
    LOG: logFile,
    STEP: step,
  });

  try {
    await verifyWithRetry(
      session,
      [...session.securityPaths, ...undeclared],
      dropped
    );
  } catch (error) {
    throw refusalAfterUndo(session, before, error);
  }

  settleUndone(session, before);
};
