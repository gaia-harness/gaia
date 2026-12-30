/**
 * One fix: the fixer under the verifier, the security writer, the fix-tier
 * gate with its repairs, then the commit and the dispositions read back.
 */
import {settleAcceptedOverBudget, settlingAccepts} from './accept-settle.js';
import {collectCi} from './ci.js';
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
import {gateWithRepairs} from './fix-gate-repairs.js';
import {openSession} from './fix-open.js';
import {saveDroppedFix} from './fix-patch.js';
import {nextRerun} from './fix-rerun.js';
import type {Rerun, RerunReason} from './fix-rerun.js';
import {resetAfterFix} from './fix-reset.js';
import {
  enforcementPromptList,
  readEnforcementPaths,
  routeUnfixable,
} from './fix-routing.js';
import {runSecurityWriters} from './fix-security.js';
import type {EarlierPathsOf, FixSession} from './fix-session.js';
import {readResult, trackedChanges} from './fix-session.js';
import {settleAbandonedFix} from './fix-settle-abandoned.js';
import {
  recordReportedSiblings,
  recordUnchangedSiblings,
} from './fix-siblings.js';
import {verifyWithRetry} from './fix-verify.js';
import {parkOnMovedHead} from './head-check.js';
import {isFixableMinor} from './minor-rubric.js';
import {readPrompt} from './model.js';
import {fixerNeighbours, listedFiles} from './neighbours.js';
import {wordingRepair} from './prompt-parts.js';
import type {Finding, FixRecord, FlowContext} from './state.js';
import {logEvent, PR_BODY_FILE} from './state.js';
import {gitText} from './step-helpers.js';
import {noteClaimedStories} from './unread-tests.js';
import {dropUnfixedWeakTests, weakTestTargets} from './weak-tests.js';

export type FixOutcome = {
  /** Why the fix was abandoned and reset, when it was. */
  abandoned?: FixAbandoned;
  after: string;
  before: string;
  /** Targets whose fix the last attempt does not hold, whether or not it committed: a drop took it out, or a rerun left the finding out. */
  dropped?: readonly Finding[];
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
    maintainerFixerPrompts(session.context) +
    ['', ...wordingRepair(session.context)].join('\n');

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
  noteClaimedStories(session, kept);
  await gateWithRepairs(session);
  refuseRemadeDrops(session);

  // Again after the writers and the gate's repairs, which edit the same tree.
  const committing = dropOverBudget(session, kept, {isAboutToCommit: true});

  // The gate passed with the dropped fix in the tree: the kept ones must pass
  // without it. Past this gate, any overrun abandons the whole round.
  if (committing.length < kept.length) {
    noteClaimedStories(session, committing);
    await gateWithRepairs(session, '-kept');
    refuseRemadeDrops(session);
    checkFixBudget(session, committing, {isAboutToCommit: true});
  }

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
  /** The round's next attempt; absent when it is over. */
  rerun?: Rerun;
};

/** One round of the fixer on `targets`: committed, or its tree reset. */
const attemptFix = async (
  context: FlowContext,
  {
    earlierPathsOf,
    enforcementPaths,
    label,
    targets,
    used,
  }: {
    earlierPathsOf?: EarlierPathsOf;
    enforcementPaths: readonly string[];
    label: string;
    targets: readonly Finding[];
    used: ReadonlySet<RerunReason>;
  }
): Promise<Attempt> => {
  parkOnMovedHead(context, 'no further fix could start');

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
  const session = await openSession(context, {
    earlierPathsOf,
    findings: targets,
    round: record.round,
  });
  let abandoned: FixAbandoned | undefined;
  let rerun: Rerun | undefined;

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
    saveDroppedFix(session, targets);

    const ending = resetAfterFix(session, error);

    // The reset discarded this round's security tests with its fixes, so the
    // record drops them before any stop, an interrupt's included, publishes it.
    if (!record.isCommitted) {
      context.state.securityTests.splice(securityTestsBefore);
    }

    // Before the rethrow and the settle, which may park: no stop loses them.
    recordReportedSiblings(session, targets, record);

    if (!(ending instanceof FixAbandoned)) throw ending;

    // Before a rerun is chosen: it would build on what no review
    // is sure to have read.
    parkOnMovedHead(context, `a fix was abandoned (${ending.shownReason})`);

    abandoned = ending;
    rerun = nextRerun(session, ending, {targets, used});
    await settleAbandonedFix(session, {
      error: ending,
      record,
      rerun,
      targets,
    });
  }

  return {
    outcome: {
      ...(abandoned === undefined ? {} : {abandoned}),
      after: record.after,
      before,
      ...(session.dropped === undefined ?
        {}
      : {dropped: session.dropped.findings}),
      heldOut: session.heldOut,
      isCommitted: record.isCommitted,
    },
    rerun,
  };
};

type FixHooks = {
  beforeFixer?: (targets: readonly Finding[]) => Promise<void>;
  earlierPathsOf?: EarlierPathsOf;
};

/**
 * Fixes the open findings in `findings` and commits the repair. A Minor
 * no fix takes, a sibling left alone (`unchangedSiblings`) and a finding about
 * the PR body are recorded, never fixed. One on a path
 * the fixer may not edit is settled without a fixer call (`routeUnfixable`). Before it commits, the tree must pass
 * `fixTreeChecks`, `changelogScopeCheck` and the scope budget; a failure
 * abandons the fix, except that a failed tree check first undoes a line-limit
 * split that stands and checks again. A fix past one finding's budget drops
 * that finding's fix alone when it separates cleanly (`dropOverBudget`), which leaves it
 * `scope-exceeded`: a Critical or Major then parks at the leftover park. One
 * that does not separate abandons the round, and the round runs again without
 * that finding, as an abandoned round can also run again without other
 * findings (`nextRerun`). When no rerun is left, it parks when a Critical or Major is
 * past its budget. Neither parks on a security finding the merge base is
 * proven to have already (`recordPreexisting`). `beforeFixer` sees the findings a fixer will get, before
 * any is paid for; what it throws stops the fix with nothing started. The first
 * fix of a reviewed head waits for its required checks and takes the ones that
 * failed too (`collectCi`). The run's first round also takes the weak tests of
 * the test judge (`weakTestTargets`), which count as Minors and never reach
 * `beforeFixer`, since what it throws can park.
 * `earlierPathsOf` gives the files a repair by the round's earlier fixes may be claimed on.
 */
const fixFindings = async (
  context: FlowContext,
  {
    beforeFixer,
    earlierPathsOf,
    findings,
    label,
  }: FixHooks & {findings: readonly Finding[]; label: string}
): Promise<FixOutcome> => {
  const before = gitText(context, 'rev-parse', 'HEAD');

  // The fixer fixes, declines or disputes an authored Minor, and what an audit's
  // own fix broke is repaired whatever holds an ordinary Minor back.
  recordMinors(
    findings.filter(
      (finding) =>
        finding.admittedAs !== 'fix-break' && !isFixableMinor(context, finding)
    )
  );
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
  const reviewed = routeUnfixable(
    context,
    open.filter((finding) => finding.file !== PR_BODY_FILE),
    enforcementPaths
  );

  if (reviewed.length === 0) {
    return {after: before, before, heldOut: [], isCommitted: false};
  }

  // Before the wait for CI, which a moved HEAD makes pointless.
  parkOnMovedHead(context, 'no further fix could start');

  const targets = [...new Set([...reviewed, ...(await collectCi(context))])];

  await beforeFixer?.(targets);

  const used = new Set<RerunReason>();

  const attempt = async (trying: readonly Finding[]): Promise<FixOutcome> => {
    const {outcome, rerun} = await attemptFix(context, {
      earlierPathsOf,
      enforcementPaths,
      label,
      targets: trying,
      used,
    });

    if (rerun === undefined) return outcome;

    used.add(rerun.reason);

    const last = await attempt(rerun.targets);

    return {
      ...last,
      dropped: [
        ...(last.dropped ?? []),
        ...trying.filter((target) => !rerun.targets.includes(target)),
      ],
    };
  };

  try {
    return await attempt([...targets, ...weakTestTargets(context)]);
  } finally {
    // On a throw too: a park may not name one.
    dropUnfixedWeakTests(context);
  }
};

/** `fixFindings`, with the findings' review threads brought up to date before and after it. */
/* eslint-disable max-params -- an optional options bag beside the three-argument contract every flow step and test stub codes against */
export const runFix = async (
  context: FlowContext,
  label: string,
  findings: readonly Finding[],
  hooks: FixHooks = {}
): Promise<FixOutcome> => {
  /* eslint-enable max-params */
  await context.syncThreads?.();

  const outcome = await fixFindings(context, {...hooks, findings, label});

  await context.syncThreads?.();

  return outcome;
};
