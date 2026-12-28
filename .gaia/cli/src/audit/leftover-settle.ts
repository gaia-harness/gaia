/** What the audit's bound leaves open: parked when a Critical, a Major or a break of its own fix, recorded for a person otherwise. */
import {recordedAccepts, settlingAccepts} from './accept-settle.js';
import type {RecordedAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import type {Acceptance} from './accept.js';
import {AuditStop} from './audit-stop.js';
import {authoredLines} from './authored-lines.js';
import {NOT_CHALLENGED_TEXT, publicName} from './challenge.js';
import {isTestRowOf} from './comment-format.js';
import {parkOnDiscardedTest} from './discarded-test.js';
import {unsettledQuestion} from './finding-notes.js';
import {isSettled} from './finding-threads-store.js';
import {
  authoredStandingMinors,
  deferByDriver,
  deferralNote,
  driverDeferral,
  parkOnAuthoredLeftStanding,
} from './minor-rubric.js';
import {leftStandingTag, REASON_TAGS} from './reason-tags.js';
import type {ReasonTag} from './reason-tags.js';
import {LEFT_STANDING} from './review-scope.js';
import {
  isSecurityHeldConflict,
  markRunSecurity,
  runSecuritySet,
} from './run-security.js';
import type {RunSecuritySet} from './run-security.js';
import type {
  AuditState,
  Finding,
  FlowContext,
  Leftover,
  LoopContext,
} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE, SUITE_SOURCE} from './state.js';

/** A confirmed Critical whose only fix edits a protected path. */
export const isProtectedCritical = (finding: Finding): boolean =>
  finding.outcome === 'protected' && finding.severity === 'Critical';

/** Parks on the first of `findings`, a protected Critical, when there is one. */
export const parkProtectedCritical = (findings: readonly Finding[]): void => {
  const [first] = findings;

  if (first === undefined) return;

  throw new AuditStop(
    'parked',
    `${publicName(first)}: a confirmed Critical whose only fix edits a protected path`,
    findings
  );
};

/**
 * Parks on the Critical and Major findings in `findings` whose fix needs more
 * than its scope budget, when there are any; `reason` replaces the default.
 */
export const parkOnScopeExceeded = (
  findings: readonly Finding[],
  reason?: string
): void => {
  const exceeded = findings.filter(
    (finding) =>
      finding.outcome === 'scope-exceeded' && isCriticalOrMajor(finding)
  );
  const [first] = exceeded;

  if (first === undefined) return;

  throw new AuditStop(
    'parked',
    reason ?? `a fix needs more than its scope budget: ${publicName(first)}`,
    exceeded
  );
};

/** The breaks of an audit's own fix, of any severity, that nothing repaired and no person accepted. */
export const unrepairedBreaks = (
  findings: readonly Finding[],
  recorded: RecordedAccepts
): Finding[] => {
  const accepts = settlingAccepts(recorded);

  return findings.filter(
    (finding) =>
      finding.admittedAs === 'fix-break' &&
      !isSettled(finding) &&
      !isAcceptedFinding(accepts, finding)
  );
};

/**
 * Parks on whatever an audit's fix broke and nothing repaired, a Minor too. Call
 * it after the repair, and again once no review is left. `isEveryStageRun` says
 * that this park cuts no stage short, so accepting it needs no further audit.
 */
export const parkOnFixBreaks = (
  {state}: FlowContext,
  {isEveryStageRun = false}: {isEveryStageRun?: boolean} = {}
): void => {
  const broken = unrepairedBreaks(state.findings, state);
  const [first] = broken;

  if (first === undefined) return;

  if (isEveryStageRun) state.isEveryStageRun = true;

  throw new AuditStop(
    'parked',
    `the audit's own fix broke something that is still broken: ${publicName(first)}`,
    broken
  );
};

const isLeftOpen = (finding: Finding, set: RunSecuritySet): boolean =>
  isCriticalOrMajor(finding) &&
  (finding.outcome === 'open' || isSecurityHeldConflict(finding, set));

const isStanding = (finding: Finding, set: RunSecuritySet): boolean =>
  finding.discardedTestTargets !== undefined ||
  isLeftOpen(finding, set) ||
  (isCriticalOrMajor(finding) &&
    (finding.outcome === 'protected' || finding.outcome === 'scope-exceeded'));

// A scope-exceeded finding an accept already settles would be asked for again.
const unacceptedStanding = (
  findings: readonly Finding[],
  recorded: RecordedAccepts
): Finding[] => {
  const accepts = settlingAccepts(recorded);
  const set = runSecuritySet(findings);
  const breaks = new Set(unrepairedBreaks(findings, recorded));

  return findings.filter(
    (finding) =>
      breaks.has(finding) ||
      (isStanding(finding, set) &&
        finding.source !== SUITE_SOURCE &&
        !(
          finding.outcome === 'scope-exceeded' &&
          isAcceptedFinding(accepts, finding)
        ))
  );
};

/**
 * Whether a park at the accepted head, which the caller checks, may leave the
 * last park's accepts in force: the run started on them, stopped on no finding,
 * such as on a failing test suite, and has nothing else still standing: a
 * Critical or Major, or a break of the audit's own fix at any severity, which
 * only a full audit would meet again.
 */
export const isAcceptedParkKept = ({
  accepted,
  findings,
  stoppingFindings,
  ...recorded
}: RecordedAccepts & {
  accepted: readonly Acceptance[];
  findings: readonly Finding[];
  stoppingFindings: readonly Finding[];
}): boolean =>
  accepted.length > 0 &&
  stoppingFindings.length === 0 &&
  unacceptedStanding(findings, recorded).length === 0;

/**
 * What a person may accept after a park that stopped on `stopping`: accepting
 * all of it stops the park, so it also holds everything else still standing (a
 * Critical or Major, or a break of the audit's own fix at any severity), which
 * the throw that parked never named. A park that named
 * none offers nothing. A scope-exceeded one an accept already settles
 * (`settlingAccepts`) is not standing: it would be asked for again. A
 * requirement-conflict park offers only its conflicts: accepting them reruns
 * the whole flow (`acceptedPark`), which fixes or parks on the rest. A failing
 * test suite is never offered: no accept makes it pass, and a park that stopped
 * only on it offers nothing.
 */
export const acceptableStopping = (
  stopping: readonly Finding[],
  findings: readonly Finding[],
  {
    isConflictPark = false,
    ...recorded
  }: RecordedAccepts & {isConflictPark?: boolean} = {}
): readonly Finding[] => {
  const offered = stopping.filter((finding) => finding.source !== SUITE_SOURCE);

  if (offered.length === 0) return [];

  if (isConflictPark) return offered;

  return [...new Set([...offered, ...unacceptedStanding(findings, recorded)])];
};

/**
 * Parks on a protected Critical, a Critical or Major past its scope budget or
 * left open, or a discarded security test.
 */
export const parkOnStanding = (context: FlowContext): void => {
  const protectedCriticals = context.state.findings.filter(isProtectedCritical);

  parkProtectedCritical(protectedCriticals);

  const accepts = settlingAccepts(context.state);

  // One a person accepted stays settled, or every later head parks on it again.
  parkOnScopeExceeded(
    context.state.findings.filter(
      (finding) => !isAcceptedFinding(accepts, finding)
    )
  );

  const set = runSecuritySet(context.state.findings);
  const leftOpen = context.state.findings.filter((finding) =>
    isLeftOpen(finding, set)
  );
  // The reason names one finding, so it names one no challenger ruled on
  // when there is one: that is what a person needs to know first.
  const first =
    leftOpen.find((finding) => finding.challenger === 'not-challenged') ??
    leftOpen[0];
  const unchallenged =
    first?.challenger === 'not-challenged' ? ` (${NOT_CHALLENGED_TEXT})` : '';

  if (first !== undefined) {
    throw new AuditStop(
      'parked',
      `a confirmed ${first.severity} was left open: ${publicName(first)}${unchallenged}`,
      leftOpen
    );
  }

  parkOnDiscardedTest(context);
};

/**
 * Parks when the run's end is already decided: a protected Critical, a
 * Critical or Major left open, or a discarded security test. A park
 * from here cut at most the CI wait short; a call that does not park records
 * nothing, since the CI path still has stages. A run that only ends an accepted park is refused until every required
 * check has passed, so an accepted park never skips CI.
 */
export const parkOnLeftovers = (context: FlowContext): void => {
  try {
    parkOnStanding(context);

    // The full loop parks on an authored Critical or Major left standing in any
    // outcome, not only open; Minors wait for `settleAuthored`, which may defer them.
    if (context.loop !== undefined) {
      const {isUnacceptedAuthored} = context.loop;

      parkOnAuthoredLeftStanding(
        context,
        (finding) => isCriticalOrMajor(finding) && isUnacceptedAuthored(finding)
      );
    }
  } catch (error) {
    context.state.isEveryStageRun = true;

    throw error;
  }
};

// The full loop's settle of the findings `unacceptedAuthored` holds for: a
// Minor raised after the last fix round, or whose fix reaches past the pull
// request, is deferred; any other `authoredLeftStanding` gives parks, since the
// loop leaves none untracked. Before it marks the last round, the loop parks on
// the standing authored Minors its fix rounds own, so once marked, one standing
// here (raised or reopened since, say, or carried from a parked run's prose
// check) has no fix round left. No mark reads every finding as raised in a round.
const settleAuthored = (context: FlowContext, loop: LoopContext): void => {
  const isAuthored = loop.isUnacceptedAuthored;

  deferByDriver(
    context,
    authoredStandingMinors(context, isAuthored),
    loop.lastRoundFindings === undefined ? 'round' : 'after-last-round'
  );

  parkOnAuthoredLeftStanding(context, isAuthored);
};

const leftoverOf = (finding: Finding, tag: ReasonTag): Leftover => {
  const question = unsettledQuestion(finding);

  return {
    class: `audit-${finding.outcome}`,
    ...(finding.failureScenario.trim() === '' ?
      {}
    : {impact: finding.failureScenario}),
    line: finding.line ?? 0,
    path: finding.file || '-',
    ...(question === undefined ? {} : {question}),
    ...(finding.raisedAt === undefined ? {} : {raisedAt: finding.raisedAt}),
    ...(finding.requirement === undefined ?
      {}
    : {requirement: finding.requirement.text}),
    severity: finding.severity,
    summary: finding.summary,
    tag,
  };
};

/**
 * Whatever is still open after the bound is recorded for a person, never
 * waved through: a Critical or Major left open parks. Every flow calls this
 * last. Each leftover carries the comment's reason tag: one a person's accept
 * settles (`settlingAccepts`) is kept by decision, any other takes
 * `leftStandingTag`'s.
 */
export const settleLeftovers = (context: FlowContext): void => {
  const {findings, leftovers} = context.state;
  const accepts = settlingAccepts(context.state);
  const isAuthored = context.loop?.isAuthored ?? authoredLines(context);

  // A refutation since the last add can end a file's cover; a mark left stale
  // here would drop the finding from the leftovers that publish shows as public.
  markRunSecurity(
    findings,
    runSecuritySet(findings, recordedAccepts(context.state))
  );

  context.state.isEveryStageRun = true;
  parkOnLeftovers(context);
  // A break an earlier run left, which no fix of this run took.
  parkOnFixBreaks(context);

  if (context.loop !== undefined) settleAuthored(context, context.loop);

  for (const finding of findings) {
    if (finding.outcome === 'open') finding.outcome = 'recorded';

    // A finding on the pull request's description is not left in the code,
    // and the merge leaves nothing to triage.
    if (
      !finding.isSecurity &&
      finding.file !== PR_BODY_FILE &&
      !leftovers.some((leftover) => isTestRowOf(leftover, finding)) &&
      LEFT_STANDING.includes(finding.outcome)
    ) {
      leftovers.push(
        leftoverOf(
          finding,
          isAcceptedFinding(accepts, finding) ?
            REASON_TAGS.kept
          : leftStandingTag(finding, isAuthored)
        )
      );
    }
  }
};

/**
 * Carried findings still standing that no stage of this run re-checks: the
 * parked run's on a rerun that a person's accepts ended, or the earlier
 * run's on the prose tier, whose caller discards what is recorded and drops
 * accepted and security-covered findings first (`settleStandingPriors`). Each
 * is recorded and listed as a full run lists its
 * leftovers, one a person's accept settles (`settlingAccepts`) as
 * kept, so the comment still shows every problem left. Under the full loop,
 * which leaves no authored Minor untracked, an unaccepted one is
 * deferred instead, under the driver's criteria (`driverDeferral`) for a Minor
 * raised after the last fix round.
 */
export const settleCarriedLeftovers = (
  state: Pick<AuditState, 'findings' | 'leftovers'>,
  standing: readonly Finding[],
  {
    accepts,
    isAuthored,
    isLoop = false,
  }: {
    accepts: readonly Acceptance[];
    isAuthored: (finding: Finding) => boolean;
    isLoop?: boolean;
  }
): void => {
  for (const carried of standing) {
    const isCarriedAuthored = isAuthored(carried);
    const deferral =
      (
        isLoop &&
        isCarriedAuthored &&
        !isCriticalOrMajor(carried) &&
        !isAcceptedFinding(accepts, carried)
      ) ?
        driverDeferral(carried, 'after-last-round')
      : undefined;

    if (deferral === undefined) {
      const finding: Finding = {
        ...carried,
        isAuthored: isCarriedAuthored,
        outcome: carried.outcome === 'open' ? 'recorded' : carried.outcome,
      };

      state.findings.push(finding);
      state.leftovers.push(
        leftoverOf(
          finding,
          isAcceptedFinding(accepts, finding) ?
            REASON_TAGS.kept
            // `finding` no longer says that the earlier run left it open; `carried` does.
          : leftStandingTag(carried, () => isCarriedAuthored)
        )
      );
    } else {
      state.findings.push({
        ...carried,
        deferral,
        isAuthored: isCarriedAuthored,
        notes: [...carried.notes, deferralNote(deferral)],
        outcome: 'deferred',
      });
    }
  }
};
