/** The fixer's repair of one failing gate step, checked by the fix verifier. */
import {droppedNote} from './fix-drop.js';
import {lengthNote} from './fix-exempt.js';
import {continueFixer} from './fix-fixer.js';
import type {FixSession} from './fix-session.js';
import {declaredPaths, trackedChanges} from './fix-session.js';
import {verifyWithRetry} from './fix-verify.js';

/** The step name a line-limit failure is sent to the fixer under (`.gaia/audit/prompts/maintainer-fixer-line-limit.md`). */
export const LINE_LIMIT_STEP_NAME = 'line-limit';

/** Sends the fixer the failing `step`, its log and any `note`, then verifies its result; a refusal past the verifier's one retry abandons the fix. */
export const repairByFixer = async (
  session: FixSession,
  {logFile, note = '', step}: {logFile: string; note?: string; step: string}
): Promise<void> => {
  const declared = declaredPaths(session);
  // The gate's own edits (an autofix, a rebuilt bundle) are in the tree
  // undeclared, so the verifier is told of them.
  const undeclared = trackedChanges(session.context).filter(
    (file) => !declared.includes(file)
  );
  const isSplitting = step === LINE_LIMIT_STEP_NAME;
  const dropped = `${droppedNote(session)}${lengthNote(session, {isSplitting})}`;

  await continueFixer(session, 'fixer-gate', {
    DROPPED: `${dropped}${note}`,
    LOG: logFile,
    STEP: step,
  });
  await verifyWithRetry(
    session,
    [...session.securityPaths, ...undeclared],
    dropped
  );
};
