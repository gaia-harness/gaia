/**
 * One fix: the fixer under the verifier, the security writer, the fix-tier
 * gate with its repairs, then the commit and the dispositions read back.
 * Also the final gate's repair loop.
 */
import path from 'node:path';
import {settleAcceptedOverBudget} from './accept-settle.js';
import {settlePreAuditCi} from './ci.js';
import {clearReprovenTests} from './discarded-test.js';
import {FixAbandoned} from './fix-abandoned.js';
import {
  checkFixBudget,
  maintainerFixerPrompts,
  recordMinors,
} from './fix-budget.js';
import {applyDispositions, commitAndPush} from './fix-commit.js';
import {changelogScopeCheck} from './fix-companions.js';
import {writeDispositions} from './fix-dispositions.js';
import {dropOverBudget, droppedNote, refuseRemadeDrops} from './fix-drop.js';
import {excludeUntracked} from './fix-exclude.js';
import {callFixer, continueFixer, restartFixer} from './fix-fixer.js';
import {fixTreeChecks} from './fix-guards.js';
import {
  enforcementPromptList,
  readEnforcementPaths,
  routeUnfixable,
} from './fix-routing.js';
import {repairWriterFile, runSecurityWriters} from './fix-security.js';
import type {FixSession} from './fix-session.js';
import {
  declaredPaths,
  readResult,
  resetTree,
  sha256,
  trackedChanges,
  verifyWithRetry,
} from './fix-session.js';
import {settleAbandonedFix} from './fix-settle-abandoned.js';
import {
  recordReportedSiblings,
  recordUnchangedSiblings,
} from './fix-siblings.js';
import {
  MANIFEST_STEP_NAME,
  readManifestBaseline,
  releaseManifestStep,
} from './gate-manifest.js';
import {runBoundedAsync, runFixGate, runGate} from './gate.js';
import {isLoopAuthoredMinor} from './minor-rubric.js';
import {AuditStop, readPrompt} from './model.js';
import {fixerNeighbours, listedFiles} from './neighbours.js';
import {addFindings} from './review.js';
import type {Finding, FixRecord, FlowContext} from './state.js';
import {logEvent, PR_BODY_FILE, timeStage} from './state.js';
import {gitText, makeTempDirectory} from './step-helpers.js';

export type FixOutcome = {
  /** Why the fix was abandoned and reset, when it was. */
  abandoned?: FixAbandoned;
  after: string;
  before: string;
  /** Majors raised for security tests still red after one code fix. */
  heldOut: Finding[];
  isCommitted: boolean;
};

// One repair per failing step, two per fix across steps: a third failure is
// a fix that does not converge, and the judge rules on its findings instead.
// The release manifest step's repairs are not counted: every fix that adds or
// deletes a shipped file fails it, since the fixer answers only after. Another
// step's repair may add or delete one too, so each earns the manifest one more.
const MAX_GATE_REPAIRS = 2;

const BASELINE_TIMEOUT_SECONDS = 600;

const openSession = async (
  context: FlowContext,
  round: number,
  findings: readonly Finding[]
): Promise<FixSession> => {
  const folder = path.join(context.auditFolder, `fix-${round}`);

  context.effects.mkdir(folder);
  excludeUntracked(context);

  const scratch = makeTempDirectory(context, "the fixer's scratch folder");

  const dispositionsFile = path.join(folder, 'dispositions.json');
  const tree = gitText(context, 'rev-parse', 'HEAD^{tree}');
  const dispositionsSha = writeDispositions(context, dispositionsFile, {
    findings,
    round,
    tree,
  });
  const baselineFile = path.join(folder, 'baseline.json');
  const baseline = await timeStage(context, 'Fix verifier', async () =>
    runBoundedAsync(context, BASELINE_TIMEOUT_SECONDS, [
      'bash',
      path.join(context.machineryRoot, '.gaia/scripts/audit-fix-verify.sh'),
      'baseline',
      '--root',
      context.root,
      '--round',
      String(round),
      '--out',
      baselineFile,
    ])
  );

  if (baseline.exitCode !== 0) {
    const output = (baseline.stdout + baseline.stderr).trim().slice(-300);

    throw new Error(
      `fix ${round} baseline refused (exit ${baseline.exitCode}): ${output}`
    );
  }

  return {
    attempts: 0,
    baselineFile,
    baselineSha: sha256(context.effects.readFile(baselineFile) ?? ''),
    context,
    dispositionsFile,
    dispositionsSha,
    fixerPrompt: '',
    fixerSession: undefined,
    folder,
    hasUsedVerifierRetry: false,
    heldOut: [],
    manifestBaseline:
      context.isMaintainerRepo ?
        await readManifestBaseline(context)
      : undefined,
    repairedSteps: new Set(),
    resultFile: path.join(scratch, 'fixer-result.json'),
    round,
    scratch,
    securityPaths: [],
    verifierScript: path.join(
      folder,
      `verifier-bin-${round}`,
      'audit-fix-verify.sh'
    ),
    writers: new Map(),
  };
};

const isIdle = (session: FixSession): boolean =>
  trackedChanges(session.context).length === 0 &&
  !(readResult(session)?.entries ?? []).some(
    (entry) => entry.disposition === 'fixed' || entry.disposition === 'disputed'
  );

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
const gateWithRepairs = async (
  session: FixSession,
  pass = ''
): Promise<void> => {
  const stem = `fix-${session.round}${pass}`;
  const repaired = session.repairedSteps;
  // The declared paths are the new files the commit stages, so the checks read.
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

const fixAndCommit = async (
  session: FixSession,
  {
    enforcementPaths,
    findings,
    label,
    record,
  }: {
    enforcementPaths: readonly string[];
    findings: readonly Finding[];
    label: string;
    record: FixRecord;
  }
): Promise<Finding[]> => {
  const neighboursFile = await fixerNeighbours(session.context, session.round);

  session.listedFiles = listedFiles(
    neighboursFile === '' ? '' : (
      (session.context.effects.readFile(neighboursFile) ?? '')
    )
  );

  const protectedPrompt =
    session.context.isUnattendedAutonomy ?
      `\n${readPrompt(session.context, 'fixer-protected-path', {})}`
    : '';

  session.fixerPrompt =
    readPrompt(session.context, 'fixer', {
      APPROVED_FILE: session.context.approvedFile ?? '',
      BRIEF_FILE: session.context.briefFile,
      DISPOSITIONS: session.dispositionsFile,
      ENFORCEMENT_PATHS: enforcementPromptList(
        enforcementPaths,
        session.context.machineryRoot
      ),
      NEIGHBOURS_FILE: neighboursFile,
      RESULT: session.resultFile,
      ROOT: session.context.root,
      ROUND: String(session.round),
      SCRATCH: session.scratch,
      TREE: gitText(session.context, 'rev-parse', 'HEAD^{tree}'),
    }) +
    protectedPrompt +
    maintainerFixerPrompts(session.context);

  const first = await callFixer(session, session.fixerPrompt);

  // Before the verifier, so a failed start does not spend its retry.
  if (!first.isOk && session.fixerSession === undefined) {
    await restartFixer(session);
  }

  if (isIdle(session)) {
    logEvent(session.context, {kind: 'fixer-idle', round: session.round});
    await continueFixer(session, 'fixer-idle', {});
  }

  await verifyWithRetry(session, []);
  // Before the writers and the gate, so a fix past its budget spends neither.
  const kept = dropOverBudget(session, findings);

  await runSecurityWriters(
    session,
    readResult(session)?.securityBehaviors ?? []
  );
  await gateWithRepairs(session);
  refuseRemadeDrops(session);

  // Again after the writers and the gate's repairs, which edit the same tree.
  const committing = dropOverBudget(session, kept, {isAboutToCommit: true});

  // The gate passed with the dropped fix in the tree: the kept ones must pass
  // without it. Past this gate, any overrun abandons the whole round.
  if (committing.length < kept.length) {
    await gateWithRepairs(session, '-kept');
    refuseRemadeDrops(session);
    checkFixBudget(session, committing, {isAboutToCommit: true});
  }

  await settlePreAuditCi(session.context);

  const committedPaths = await commitAndPush(session, label, record);

  await applyDispositions(session, committing, committedPaths);
  recordReportedSiblings(session, findings, record);
  logEvent(session.context, {
    fixed: findings.filter((finding) => finding.outcome === 'fixed').length,
    head: record.after,
    kind: 'fix',
    label,
    outcome: record.outcome,
    round: session.round,
  });

  return committing;
};

/**
 * Fixes the open findings in `findings` once and commits the repair. A Minor
 * outside the prose check (other than an authored one in the full loop), a
 * sibling in code the pull request did not change and a finding about the PR
 * body are recorded, never fixed, and one on a path
 * the fixer may not edit is settled without a fixer call (`routeUnfixable`). Before it commits, the tree must pass
 * `fixTreeChecks`, `changelogScopeCheck` and the scope budget; a failure
 * abandons the fix. A fix past one finding's budget drops that finding's fix
 * alone when it separates cleanly (`dropOverBudget`), which leaves it
 * `scope-exceeded` for the leftover park; one that does not abandons the fix
 * and parks.
 */
export const runFix = async (
  context: FlowContext,
  label: string,
  findings: readonly Finding[]
): Promise<FixOutcome> => {
  const before = gitText(context, 'rev-parse', 'HEAD');

  // The full loop's fixer fixes, declines or disputes an authored Minor.
  recordMinors(
    findings.filter((finding) => !isLoopAuthoredMinor(context, finding))
  );
  recordUnchangedSiblings(context, findings);
  settleAcceptedOverBudget(context.state.everyAccept ?? [], findings);

  const open = findings.filter((finding) => finding.outcome === 'open');

  for (const finding of open.filter(
    (candidate) => candidate.file === PR_BODY_FILE
  )) {
    finding.outcome = 'recorded';
    finding.notes.push('a PR body finding: recorded, not fixed by the fixer');
  }

  const enforcementPaths = readEnforcementPaths(context);
  const targets = routeUnfixable(
    context,
    open.filter((finding) => finding.file !== PR_BODY_FILE),
    enforcementPaths
  );

  if (targets.length === 0) {
    return {after: before, before, heldOut: [], isCommitted: false};
  }

  const record: FixRecord = {
    after: before,
    before,
    isCommitted: false,
    label,
    outcome: 'started',
    round: context.state.fixes.length + 1,
  };

  context.state.fixes.push(record);

  const securityTestsBefore = context.state.securityTests.length;
  const session = await openSession(context, record.round, targets);
  let abandoned: FixAbandoned | undefined;

  try {
    const committed = await fixAndCommit(session, {
      enforcementPaths,
      findings: targets,
      label,
      record,
    });

    if (record.isCommitted) clearReprovenTests(session, committed);
  } catch (error) {
    // Any stop mid-fix (an interrupt, a rate limit, a park) leaves the
    // fixer's uncommitted edits; the next run would start on them.
    resetTree(context);

    // The reset discarded this round's security tests with its fixes, so the
    // record drops them before any stop, an interrupt's included, publishes it.
    if (!record.isCommitted) {
      context.state.securityTests.splice(securityTestsBefore);
    }

    // Before the rethrow and the settle, which may park: no stop loses them.
    recordReportedSiblings(session, targets, record);

    if (!(error instanceof FixAbandoned)) throw error;

    abandoned = error;
    settleAbandonedFix(session, {error, record, targets});
  }

  return {
    ...(abandoned === undefined ? {} : {abandoned}),
    after: record.after,
    before,
    heldOut: session.heldOut,
    isCommitted: record.isCommitted,
  };
};

/**
 * Runs the final tier; a failing step gets one repair (`maximumRepairs` in
 * all), each committed through a fix with its own fix tier. Still failing
 * parks.
 */
export const repairFinalGate = async (
  context: FlowContext,
  maximumRepairs = MAX_GATE_REPAIRS
): Promise<FixOutcome> => {
  const before = gitText(context, 'rev-parse', 'HEAD');
  const repaired = new Set<string>();
  const heldOut: Finding[] = [];
  const repairs: Finding[] = [];
  let gate = await runGate(context, 'final', 'final-1');

  while (!gate.isPassing) {
    const failedStep = gate.failedStep ?? 'unknown';

    if (repaired.has(failedStep) || repaired.size >= maximumRepairs) {
      throw new AuditStop('parked', `final gate: ${failedStep}`);
    }

    repaired.add(failedStep);
    const [repair] = addFindings(context, 'final-gate', [
      {
        failure_scenario: `the final gate fails at its ${failedStep} step; the log is ${gate.logFile}, read its end`,
        file: '',
        severity: 'Major',
        summary: `the final gate fails at its ${failedStep} step`,
      },
    ]);

    if (repair !== undefined) {
      repairs.push(repair);
      repair.challenger = 'stands';
      repair.challengerText = 'a failing gate step is not challenged';
    }

    // eslint-disable-next-line no-await-in-loop -- the final tier reruns on the repair this fix commits
    const outcome = await runFix(context, 'final-gate', repair ? [repair] : []);

    heldOut.push(...outcome.heldOut);
    // eslint-disable-next-line no-await-in-loop -- the final tier reruns on the repair just committed
    gate = await runGate(context, 'final', `final-${repaired.size + 1}`);
  }

  // A step that now passes was repaired, whatever the fixer's own entry said.
  for (const finding of repairs.filter(
    (candidate) => candidate.outcome === 'open'
  )) {
    finding.outcome = 'fixed';
  }

  const after = gitText(context, 'rev-parse', 'HEAD');

  return {after, before, heldOut, isCommitted: after !== before};
};
