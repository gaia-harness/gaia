/**
 * The fix tier's gate with its repairs: each failing step sent back to the
 * fixer or the security writer that owns it.
 */
import {FixAbandoned} from './fix-abandoned.js';
import {changelogScopeCheck} from './fix-companions.js';
import {stageablePaths} from './fix-declared.js';
import {findingClass} from './fix-entry.js';
import {removeLintExemptions, removeStaleMarkers} from './fix-exempt.js';
import {canAskUndo, repairByFixer} from './fix-gate-fixer.js';
import {fixTreeChecks} from './fix-guards.js';
import type {LengthFailure} from './fix-length.js';
import {readLengthFailure} from './fix-length.js';
import {repairWriterFile} from './fix-security.js';
import type {FixSession} from './fix-session.js';
import {changedPaths} from './fix-session.js';
import {changedSinceSplit, undoSplits} from './fix-split-undo.js';
import {answerLength} from './fix-split.js';
import {standingFixes} from './fix-undo.js';
import {MANIFEST_STEP_NAME, releaseManifestStep} from './gate-manifest.js';
import {UNDECLARED_FILES_STEP_NAME} from './gate-new-files.js';
import type {GateResult} from './gate-steps.js';
import {runFixGate} from './gate.js';
import {isWeakTest} from './state.js';
import type {Finding} from './state.js';
import {noteClaimedStories} from './unread-tests.js';

// One repair per failing step, two per fix across steps: a third failure is
// a fix that does not converge: the fixer undoes it alone when it can, or the
// round is abandoned.
// The release manifest step's repairs are not counted: every fix that adds or
// deletes a shipped file fails it, since the fixer answers only after. Another
// step's repair may add or delete one too, so each earns the manifest one more.
// The undeclared-files repair is not counted either: the file may be a check's
// own output, left by the gate run before it.
// What answers a harness file's length is not counted either, and keeps the fix;
// `exemptFromLimit`, `readHarness` and `readLint` hold the exceptions. After a
// split only the release manifest gets a repair, since any other could rewrite
// a new file, which the scope budget skips and the pure-move check never
// rereads: a failure that needs one undoes the split and keeps the fix.
export const MAX_GATE_REPAIRS = 2;

const UNCOUNTED_STEPS = [MANIFEST_STEP_NAME, UNDECLARED_FILES_STEP_NAME];

const isRepairSpent = (
  repaired: ReadonlySet<string>,
  failedStep: string,
  isManifestRepaired: boolean
): boolean => {
  if (failedStep === MANIFEST_STEP_NAME) return isManifestRepaired;

  const counted = [...repaired].filter(
    (step) => !UNCOUNTED_STEPS.includes(step)
  ).length;

  return (
    repaired.has(failedStep) ||
    (!UNCOUNTED_STEPS.includes(failedStep) && counted >= MAX_GATE_REPAIRS)
  );
};

/**
 * Sends an ordinary failure to the security writers whose tests the failed
 * step's output names, else to the fixer: a step that failed beside it has its
 * repair when the tier reruns. Both read the log less what it says of length
 * (`withoutLength`): the driver answers that itself once nothing else fails.
 */
const repairStep = async (
  session: FixSession,
  {
    failedLog,
    failedStep,
    log,
    logFile,
    withoutLength,
  }: Pick<LengthFailure, 'withoutLength'> & {
    failedLog: string;
    failedStep: string;
    log: string;
    logFile: string;
  }
): Promise<void> => {
  const shown = withoutLength(log);
  const failedShown = withoutLength(failedLog);
  const shownFile =
    shown === log ? logFile : logFile.replace(/\.log$/, '-shown.log');

  if (shown !== log) session.context.effects.writeFile(shownFile, shown);

  // The manifest's report names a writer's new test, and an undeclared file can
  // be named after one. Only the fixer can answer either.
  const writerFiles = session.securityPaths.filter(
    (file) =>
      !UNCOUNTED_STEPS.includes(failedStep) &&
      session.writers.has(file) &&
      failedShown.includes(file)
  );

  for (const file of writerFiles) {
    // eslint-disable-next-line no-await-in-loop -- each writer repair is checked against the tree the one before it left
    await repairWriterFile(session, file, {
      failedStep,
      logFile: shownFile,
    });
  }

  if (writerFiles.length === 0) {
    await repairByFixer(session, {logFile: shownFile, step: failedStep});
  }
};

/**
 * Answers one failing gate run: the length alone, a split the failure followed,
 * or an ordinary repair. Returns whether that was the release manifest's repair.
 */
const answerFailure = async (
  session: FixSession,
  gate: GateResult,
  isManifestRepaired: boolean
): Promise<boolean> => {
  const {failedLog = '', failedStep = 'unknown', logFile} = gate;
  const repaired = session.repairedSteps;
  const log = session.context.effects.readFile(logFile) ?? '';
  const length = await readLengthFailure(session, failedStep, log);

  removeLintExemptions(session, length.stale);

  if (length.isAlone) {
    // A security writer's test included: its writer may edit no other file, so
    // only the fixer can split it.
    await answerLength(session, length.tooLong, logFile);

    return false;
  }

  const isManifest = failedStep === MANIFEST_STEP_NAME;

  // The undo gets one gate run: only a step outside the count is repaired after it.
  const isSpent =
    isRepairSpent(repaired, failedStep, isManifestRepaired) ||
    (session.isUndoAsked === true && !UNCOUNTED_STEPS.includes(failedStep));

  if (session.split !== undefined && (!isManifest || isSpent)) {
    undoSplits(session, `the gate failed at ${failedStep} after a split`);

    return false;
  }

  if (isSpent && canAskUndo(session)) {
    session.isUndoAsked = true;
    await repairByFixer(session, {
      isUndoOnly: true,
      logFile,
      step: failedStep,
    });

    return false;
  }

  if (isSpent) {
    const reason = `gate failed at ${failedStep}`;

    throw new FixAbandoned(reason, reason);
  }

  repaired.add(failedStep);

  let changed: string | undefined;

  try {
    await repairStep(session, {
      failedLog,
      failedStep,
      log,
      logFile,
      withoutLength: length.withoutLength,
    });
    changed = changedSinceSplit(session);
  } catch (error) {
    if (!(error instanceof FixAbandoned) || session.split === undefined) {
      throw error;
    }

    changed = error.message;
  }

  if (changed === undefined) return isManifest;

  undoSplits(session, changed);

  return false;
};

/**
 * The fix tier after the fix, each failing step repaired once and two in all
 * across the fix's gate and its rerun after a drop, then the tree checks. A
 * harness file the fix took over a length limit is answered outside that count,
 * once nothing else fails: a TypeScript file that may be split is, and any file
 * still over gets a comment that exempts it until it is split later
 * (`answerLength`). The release
 * manifest step is repaired by the fixer, also outside that count: once in each
 * of those gates, once more after each other step's repair or split, and never
 * twice in a row within one. The undeclared-files step's one repair is outside
 * that count too. After a split, a failure that needs any repair but the
 * manifest's undoes the split, and so does a failed tree check. Once the
 * repairs are spent the fixer gets one more turn, which may only undo the fix
 * that breaks the step (`canAskUndo`). `targets` are the findings the fixer was
 * asked to fix, one it declined or a repair undid included. `pass` keeps the
 * rerun's logs apart from the first gate's.
 */
export const gateWithRepairs = async (
  session: FixSession,
  targets: readonly Finding[],
  pass = ''
): Promise<void> => {
  const stem = `fix-${session.round}${pass}`;

  const fixGate = async (run: number) => {
    // Before each run: a repair can give up a story the fixer had reported fixed.
    noteClaimedStories(session, targets);

    // With no suite state the gate runs the unit suite itself. Only a weak
    // test's fix in the tree asks for that: the fixer can decline one, or edit
    // its file and still call it polish, and a repair can undo one.
    const dropped = new Set(session.dropped?.findings.map(findingClass));
    const weak = targets.filter(
      (target) => isWeakTest(target) && !dropped.has(findingClass(target))
    );
    const weakClasses = new Set(weak.map(findingClass));
    const changed = weak.length > 0 ? changedPaths(session.context) : [];
    const isWeakFixInTree =
      weak.some(({file, trackedFile}) =>
        changed.includes(trackedFile ?? file)
      ) ||
      standingFixes(session).some((entry) =>
        weakClasses.has(entry.findingClass)
      );
    const gated =
      isWeakFixInTree ?
        {...session.context, suite: undefined}
      : session.context;

    return runFixGate(gated, `${stem}-${run}`, {
      manifestStep: () => releaseManifestStep(session),
      newFiles: stageablePaths(session),
    });
  };
  let gate = await fixGate(1);
  let runs = 1;
  let isManifestRepaired = false;

  const rerunGate = async (): Promise<void> => {
    runs += 1;
    gate = await fixGate(runs);
  };

  const passGate = async (): Promise<void> => {
    // A marker that excuses nothing any more is taken off a passing tree,
    // which then has to pass again.
    while (!gate.isPassing || removeStaleMarkers(session)) {
      if (!gate.isPassing) {
        // eslint-disable-next-line no-await-in-loop -- a repair waits on the gate run before it
        isManifestRepaired = await answerFailure(
          session,
          gate,
          isManifestRepaired
        );
      }

      // eslint-disable-next-line no-await-in-loop -- the tier reruns on the repair just made
      await rerunGate();
    }
  };

  const treeProblem = (): FixAbandoned | undefined => {
    for (const check of [...fixTreeChecks, changelogScopeCheck]) {
      const problem = check(session.context);

      if (problem !== undefined) return problem;
    }

    return undefined;
  };

  await passGate();

  let problem = treeProblem();

  // A split alone can fail a tree check, such as by moving approved wording.
  if (problem !== undefined && session.split !== undefined) {
    undoSplits(session, problem.message);
    await rerunGate();
    await passGate();
    problem = treeProblem();
  }

  if (problem !== undefined) throw problem;
};
