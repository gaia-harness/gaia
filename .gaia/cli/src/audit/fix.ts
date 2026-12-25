/**
 * One fix: the fixer under the verifier, the security writer, the fix-tier
 * gate with its repairs, then the commit and the dispositions read back.
 * Also the final gate's repair loop.
 */
import {settleAcceptedOverBudget, settlingAccepts} from './accept-settle.js';
import {settlePreAuditCi} from './ci.js';
import {clearReprovenTests} from './discarded-test.js';
import {FixAbandoned} from './fix-abandoned.js';
import {
  checkFixBudget,
  maintainerFixerPrompts,
  recordMinors,
} from './fix-budget.js';
import {applyDispositions, commitAndPush} from './fix-commit.js';
import {dropOverBudget, refuseRemadeDrops} from './fix-drop.js';
import {callFixer, continueFixer, restartFixer} from './fix-fixer.js';
import {gateWithRepairs, MAX_GATE_REPAIRS} from './fix-gate-repairs.js';
import {openSession} from './fix-open.js';
import {saveDroppedFix} from './fix-patch.js';
import {rerunTargets} from './fix-rerun.js';
import {
  enforcementPromptList,
  readEnforcementPaths,
  routeUnfixable,
} from './fix-routing.js';
import {runSecurityWriters} from './fix-security.js';
import type {FixSession} from './fix-session.js';
import {readResult, resetTree, trackedChanges} from './fix-session.js';
import {settleAbandonedFix} from './fix-settle-abandoned.js';
import {
  recordReportedSiblings,
  recordUnchangedSiblings,
} from './fix-siblings.js';
import {verifyWithRetry} from './fix-verify.js';
import {runGate} from './gate.js';
import {isFixableMinor} from './minor-rubric.js';
import {AuditStop, readPrompt} from './model.js';
import {fixerNeighbours, listedFiles} from './neighbours.js';
import {addFindings} from './review.js';
import type {Finding, FixRecord, FlowContext} from './state.js';
import {logEvent, PR_BODY_FILE} from './state.js';
import {gitText} from './step-helpers.js';

export type FixOutcome = {
  /** Why the fix was abandoned and reset, when it was. */
  abandoned?: FixAbandoned;
  after: string;
  before: string;
  /** Majors raised for security tests still red after one code fix. */
  heldOut: Finding[];
  isCommitted: boolean;
};

const isIdle = (session: FixSession): boolean =>
  trackedChanges(session.context).length === 0 &&
  !(readResult(session)?.entries ?? []).some(
    (entry) => entry.disposition === 'fixed' || entry.disposition === 'disputed'
  );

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
      DESIGN_CHOICES_FILE: session.context.designChoicesFile ?? '',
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

  const committedPaths = await commitAndPush(session, findings, {
    label,
    record,
  });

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

type Attempt = {
  outcome: FixOutcome;
  /** The findings to fix again without the one that overran its budget; empty when the round is over. */
  rerun: readonly Finding[];
};

/** One round of the fixer on `targets`: committed, or its tree reset. */
const attemptFix = async (
  context: FlowContext,
  {
    enforcementPaths,
    isRerunAllowed,
    label,
    targets,
  }: {
    enforcementPaths: readonly string[];
    isRerunAllowed: boolean;
    label: string;
    targets: readonly Finding[];
  }
): Promise<Attempt> => {
  const before = gitText(context, 'rev-parse', 'HEAD');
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
  let rerun: readonly Finding[] = [];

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
    // fixer's uncommitted edits; the next run would start on them. They are
    // saved first, so a dropped fix can still be read and applied by hand.
    saveDroppedFix(
      session,
      targets.filter(
        (finding) => session.dropped?.findings.includes(finding) !== true
      )
    );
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
    rerun = isRerunAllowed ? rerunTargets(error, targets) : [];
    await settleAbandonedFix(session, {
      error,
      isRerunning: rerun.length > 0,
      record,
      targets,
    });
  }

  return {
    outcome: {
      ...(abandoned === undefined ? {} : {abandoned}),
      after: record.after,
      before,
      heldOut: session.heldOut,
      isCommitted: record.isCommitted,
    },
    rerun,
  };
};

/**
 * Fixes the open findings in `findings` and commits the repair. A Minor
 * outside the prose check that is not on the pull request's own lines, a
 * sibling in code the pull request did not change and a finding about the PR
 * body are recorded, never fixed, and one on a path
 * the fixer may not edit is settled without a fixer call (`routeUnfixable`). Before it commits, the tree must pass
 * `fixTreeChecks`, `changelogScopeCheck` and the scope budget; a failure
 * abandons the fix. A fix past one finding's budget drops that finding's fix
 * alone when it separates cleanly (`dropOverBudget`), which leaves it
 * `scope-exceeded`: a Critical or Major then parks at the leftover park. One
 * that does not separate abandons the round, and the round runs again once
 * without that finding (`rerunTargets`). When it has no other finding to run
 * for, or the second round overruns too, it parks when a Critical or Major is
 * past its budget. Neither parks on a security finding the merge base is
 * proven to have already (`recordPreexisting`). `beforeFixer` sees the findings a fixer will get, before
 * any is paid for; what it throws stops the fix with nothing started.
 */
/* eslint-disable max-params -- an optional options bag beside the three-argument contract every flow step and test stub codes against */
export const runFix = async (
  context: FlowContext,
  label: string,
  findings: readonly Finding[],
  {
    beforeFixer,
  }: {beforeFixer?: (targets: readonly Finding[]) => Promise<void>} = {}
): Promise<FixOutcome> => {
  /* eslint-enable max-params */
  const before = gitText(context, 'rev-parse', 'HEAD');

  // The fixer fixes, declines or disputes an authored Minor.
  recordMinors(findings.filter((finding) => !isFixableMinor(context, finding)));
  recordUnchangedSiblings(context, findings);
  settleAcceptedOverBudget(settlingAccepts(context.state), findings);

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

  await beforeFixer?.(targets);

  const first = await attemptFix(context, {
    enforcementPaths,
    isRerunAllowed: true,
    label,
    targets,
  });

  if (first.rerun.length === 0) return first.outcome;

  const second = await attemptFix(context, {
    enforcementPaths,
    isRerunAllowed: false,
    label,
    targets: first.rerun,
  });

  return second.outcome;
};

/**
 * Runs the final tier; a failing step gets one repair (`maximumRepairs` in
 * all), each committed through a fix with its own fix tier. Still failing
 * parks; a refused step (exit 75) parks with no repair.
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
