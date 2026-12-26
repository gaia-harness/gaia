/**
 * The fix tier's gate with its repairs: each failing step sent back to the
 * fixer or the security writer that owns it.
 */
import {FixAbandoned} from './fix-abandoned.js';
import {changelogScopeCheck} from './fix-companions.js';
import {repairByFixer} from './fix-gate-fixer.js';
import {fixTreeChecks} from './fix-guards.js';
import {repairWriterFile} from './fix-security.js';
import type {FixSession} from './fix-session.js';
import {declaredPaths} from './fix-session.js';
import {filesToSplit, withoutDeferredSplit} from './fix-split-files.js';
import {checkSplitKept, splitOverLimit} from './fix-split.js';
import {MANIFEST_STEP_NAME, releaseManifestStep} from './gate-manifest.js';
import {UNDECLARED_FILES_STEP_NAME} from './gate-new-files.js';
import {runFixGate} from './gate.js';

// One repair per failing step, two per fix across steps: a third failure is
// a fix that does not converge, and the judge rules on its findings instead.
// The release manifest step's repairs are not counted: every fix that adds or
// deletes a shipped file fails it, since the fixer answers only after. Another
// step's repair may add or delete one too, so each earns the manifest one more.
// A line-limit split is not counted either: file length alone never drops a
// fix while the split is untried, unless the file is release-excluded by its
// own line, or `filesToSplit` leaves the step an ordinary one. A split earns no
// repair after it: any later failure but the release manifest's drops the fix,
// since a repair could rewrite a new file, which the scope budget skips and the
// pure-move check never rereads. `checkSplitKept` holds the manifest's own
// repair to that.
// The undeclared-files repair is not counted either: the file may be a check's
// own output, left by the gate run before it.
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
 * repair when the tier reruns. While a split waits on this repair, both read a
 * copy of the log that leaves the line-limit failure out
 * (`withoutDeferredSplit`).
 */
const repairStep = async (
  session: FixSession,
  {
    failedLog,
    failedStep,
    log,
    logFile,
  }: {failedLog: string; failedStep: string; log: string; logFile: string}
): Promise<void> => {
  const shown = withoutDeferredSplit(session, failedStep, log);
  const failedShown = withoutDeferredSplit(session, failedStep, failedLog);
  const shownFile =
    shown === log ? logFile : logFile.replace(/\.log$/, '-shown.log');

  if (shown !== log) session.context.effects.writeFile(shownFile, shown);

  // The manifest's report names a writer's new test, whose answer only the
  // fixer can give.
  const writerFiles = session.securityPaths.filter(
    (file) =>
      failedStep !== MANIFEST_STEP_NAME &&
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
 * The fix tier after the fix, each failing step repaired once and two in all
 * across the fix's gate and its rerun after a drop, then the tree checks. A
 * file the fix took over the harness line limit is split by the fixer, outside
 * that count (`splitOverLimit`), and after a split any failing step but the
 * release manifest's abandons the fix. The release manifest step is repaired by
 * the fixer, also outside that count: once in each of those gates, once more
 * after each other step's repair or split, and never twice in a row within one.
 * The undeclared-files step's one repair is outside that count too.
 * `pass` keeps the rerun's logs apart from the first gate's.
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
    const {failedLog = '', failedStep = 'unknown', logFile} = gate;
    const log = session.context.effects.readFile(logFile) ?? '';
    // A security writer's test included: its writer may edit no other file, so
    // only the fixer can split it.
    const overLimit = filesToSplit(session, failedStep, log);

    if (overLimit.length > 0) {
      // eslint-disable-next-line no-await-in-loop -- the tier reruns on the split just made
      await splitOverLimit(session, overLimit, logFile);
    } else {
      if (
        failedStep !== MANIFEST_STEP_NAME &&
        (session.split?.created.size ?? 0) > 0
      ) {
        throw new FixAbandoned(
          `line limit: gate failed at ${failedStep} after a split`,
          `the fix takes a file over the line limit, and its split failed the gate at ${failedStep}`
        );
      }

      if (isRepairSpent(repaired, failedStep, isManifestRepaired)) {
        const reason = `gate failed at ${failedStep}`;

        throw new FixAbandoned(reason, reason);
      }

      repaired.add(failedStep);
      // eslint-disable-next-line no-await-in-loop -- a repair waits on the gate run before it
      await repairStep(session, {failedLog, failedStep, log, logFile});
      checkSplitKept(session);
    }

    isManifestRepaired = failedStep === MANIFEST_STEP_NAME;
    runs += 1;
    // eslint-disable-next-line no-await-in-loop -- the tier reruns on the repair just made
    gate = await fixGate(runs);
  }

  for (const check of [...fixTreeChecks, changelogScopeCheck]) {
    const problem = check(session.context);

    if (problem !== undefined) throw problem;
  }
};
