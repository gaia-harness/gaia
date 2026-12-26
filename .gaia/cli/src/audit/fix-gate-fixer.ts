/** The fixer's repair of one failing gate step, checked by the fix verifier. */
import {droppedNote} from './fix-drop.js';
import {continueFixer} from './fix-fixer.js';
import type {FixSession} from './fix-session.js';
import {
  declaredPaths,
  trackedChanges,
  undeclaredUntracked,
} from './fix-session.js';
import {verifyWithRetry} from './fix-verify.js';

/** Sends the fixer the failing `step`, its log and any `note`, then verifies its result; a refusal past the verifier's one retry abandons the fix. */
export const repairByFixer = async (
  session: FixSession,
  {logFile, note = '', step}: {logFile: string; note?: string; step: string}
): Promise<void> => {
  const declared = declaredPaths(session);
  // The gate's own edits (an autofix, a rebuilt bundle) are in the tree
  // undeclared, so the verifier is told of them. So are the untracked files no
  // declaration covers: a person may have made one, and a refusal would press
  // the fixer to delete or declare it. The gate that follows still fails on one
  // nobody declared.
  const undeclared = [
    ...trackedChanges(session.context).filter(
      (file) => !declared.includes(file)
    ),
    ...undeclaredUntracked(session),
  ];
  const dropped = droppedNote(session);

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
