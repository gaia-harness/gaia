/**
 * The fix tier's gate with its repairs: each failing step sent back to the
 * fixer or the security writer that owns it.
 */
import {FixAbandoned} from './fix-abandoned.js';
import {changelogScopeCheck} from './fix-companions.js';
import {droppedNote} from './fix-drop.js';
import {continueFixer} from './fix-fixer.js';
import {fixTreeChecks} from './fix-guards.js';
import {repairWriterFile} from './fix-security.js';
import type {FixSession} from './fix-session.js';
import {declaredPaths, trackedChanges} from './fix-session.js';
import {verifyWithRetry} from './fix-verify.js';
import {MANIFEST_STEP_NAME, releaseManifestStep} from './gate-manifest.js';
import {runFixGate} from './gate.js';

// One repair per failing step, two per fix across steps: a third failure is
// a fix that does not converge, and the judge rules on its findings instead.
// The release manifest step's repairs are not counted: every fix that adds or
// deletes a shipped file fails it, since the fixer answers only after. Another
// step's repair may add or delete one too, so each earns the manifest one more.
export const MAX_GATE_REPAIRS = 2;

const isRepairSpent = (
  repaired: ReadonlySet<string>,
  failedStep: string,
  isManifestRepaired: boolean
): boolean => {
  if (failedStep === MANIFEST_STEP_NAME) return isManifestRepaired;

  const counted = repaired.size - (repaired.has(MANIFEST_STEP_NAME) ? 1 : 0);

  return repaired.has(failedStep) || counted >= MAX_GATE_REPAIRS;
};

/**
 * The fix tier after the fix, each failing step repaired once and two in all
 * across the fix's gate and its rerun after a drop, then the tree checks. The
 * release manifest step is repaired by the fixer, outside that count: once in
 * each of those gates, once more after each other step's repair, and never
 * twice in a row within one. `pass` keeps the rerun's logs apart from the
 * first gate's.
 */
export const gateWithRepairs = async (
  session: FixSession,
  pass = ''
): Promise<void> => {
  const stem = `fix-${session.round}${pass}`;
  const repaired = session.repairedSteps;
  const fixGate = async (run: number) =>
    runFixGate(session.context, `${stem}-${run}`, {
      manifestStep: () => releaseManifestStep(session),
      newFiles: declaredPaths(session),
    });
  let gate = await fixGate(1);
  let runs = 1;
  let isManifestRepaired = false;

  while (!gate.isPassing) {
    const failedStep = gate.failedStep ?? 'unknown';
    const isManifest = failedStep === MANIFEST_STEP_NAME;

    if (isRepairSpent(repaired, failedStep, isManifestRepaired)) {
      const reason = `gate failed at ${failedStep}`;

      throw new FixAbandoned(reason, reason);
    }

    isManifestRepaired = isManifest;
    repaired.add(failedStep);

    const log = session.context.effects.readFile(gate.logFile) ?? '';
    // The manifest's report names a writer's new test, whose answer only the
    // fixer can give.
    const writerFiles = session.securityPaths.filter(
      (file) => !isManifest && session.writers.has(file) && log.includes(file)
    );

    if (writerFiles.length > 0) {
      for (const file of writerFiles) {
        // eslint-disable-next-line no-await-in-loop -- each writer repair is checked against the tree the one before it left
        await repairWriterFile(session, file, {
          failedStep,
          logFile: gate.logFile,
        });
      }
    } else {
      const declared = declaredPaths(session);
      const gatePaths = trackedChanges(session.context).filter(
        (file) => !declared.includes(file)
      );

      const dropped = droppedNote(session);

      // eslint-disable-next-line no-await-in-loop -- a repair waits on the gate run before it
      await continueFixer(session, 'fixer-gate', {
        DROPPED: dropped,
        LOG: gate.logFile,
        STEP: failedStep,
      });
      // eslint-disable-next-line no-await-in-loop -- the verifier judges the repair just made
      await verifyWithRetry(
        session,
        [...session.securityPaths, ...gatePaths],
        dropped
      );
    }

    runs += 1;
    // eslint-disable-next-line no-await-in-loop -- the tier reruns on the repair just made
    gate = await fixGate(runs);
  }

  for (const check of [...fixTreeChecks, changelogScopeCheck]) {
    const problem = check(session.context);

    if (problem !== undefined) throw problem;
  }
};
