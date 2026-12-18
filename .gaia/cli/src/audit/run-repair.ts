import {
  settleAcceptedConflicts,
  settleAcceptedOverBudget,
  settlingAccepts,
} from './accept-settle.js';
import {confirmedFindings, publicName, publicStem} from './challenge.js';
import {firstSentence} from './comment-format.js';
import {redirectFinding} from './direction-check.js';
import {parkOnDiscardedTest} from './discarded-test.js';
import {
  recordUnchangedSiblings,
  withoutReportedSiblings,
} from './fix-siblings.js';
import type {FixOutcome} from './fix.js';
import type {FlowSteps} from './flow-steps.js';
import {settleConflicts} from './judge.js';
import {isProtectedCritical, parkProtectedCritical} from './leftover-settle.js';
import {
  authoredOpenMinors,
  deferByDriver,
  isLoopAuthoredMinor,
  PAST_REACH_NOTE,
} from './minor-rubric.js';
import type {RaisedIn} from './minor-rubric.js';
import {AuditStop, explainedPark} from './model.js';
import {foldTriedMinors} from './re-raised-minors.js';
import {isCarriedJudged} from './re-report.js';
import {fixReviewRange} from './scoped-review.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, PROSE_SOURCE} from './state.js';

export const park = (
  reason: string,
  stopping: readonly Finding[] = []
): AuditStop => new AuditStop('parked', reason, stopping);

export const openFindings = (findings: readonly Finding[]): Finding[] =>
  findings.filter((finding) => finding.outcome === 'open');

/** One flow's context, held-out findings and steps. */
export type Flow = {
  context: FlowContext;
  heldOut: Finding[];
  /** Set for a bound whose discarded security test a later fix round retries. */
  isParkHeld?: boolean;
  steps: FlowSteps;
};

/** The part of a flow one fix needs, which the default flow has too. */
type FixFlow = Pick<Flow, 'context' | 'heldOut'> & {
  steps: Pick<FlowSteps, 'checkDirection' | 'runFix'>;
};

// The findings that each stand for a failing security test: held out, or
// discarded with an abandoned fix.
const standingSecurityTests = ({state}: FlowContext): Finding[] =>
  state.findings.filter(
    (finding) =>
      finding.discardedTestTargets !== undefined ||
      (finding.outcome === 'open' &&
        finding.source.startsWith('security-test-'))
  );

// What a park on `finding` alone offers for an accept. Its list takes in every
// finding still standing (`acceptableStopping`), so it offers nothing when that
// takes in a failing security test the judge's own park would not have offered
// (`offeredByJudge` holds those it would): accepting the list would waive it.
const offeredAlone = (
  context: FlowContext,
  finding: Finding,
  offeredByJudge: ReadonlySet<Finding>
): readonly Finding[] =>
  (
    standingSecurityTests(context).every(
      (test) => test === finding || offeredByJudge.has(test)
    )
  ) ?
    [finding]
  : [];

// Every fix of a reviewed finding passes here, so each judge's direction is
// checked once, before any fixer is paid to follow it, and only for a finding
// a fixer will get.
const parkOnBadDirection = async (
  {context, steps}: FixFlow,
  findings: readonly Finding[]
): Promise<void> => {
  for (const finding of findings) {
    if (finding.isDirectionUnchecked === true) {
      const isConflict = finding.isConflictDirection === true;

      delete finding.isDirectionUnchecked;
      delete finding.isConflictDirection;

      // eslint-disable-next-line no-await-in-loop -- the first direction that cannot land parks the run, so no later check is paid for
      const bad = await steps.checkDirection(context, finding);

      if (bad !== undefined) {
        // As the judge's own conflict park: only the conflict is offered, and
        // accepting it reruns the whole flow.
        if (isConflict && bad.stopping.length > 0) {
          context.state.isConflictPark = true;
        }

        throw park(bad.reason, bad.stopping);
      }
    }
  }
};

// A loop's authored Minor whose direction needs an enforcement path is past the
// pull request's reach once its fixer declines it or its fix is abandoned, so
// the driver defers it. `noteCounts` is each finding's note count before the fix.
const notePastReach = (
  context: FlowContext,
  noteCounts: ReadonlyMap<Finding, number>,
  {abandoned}: Pick<FixOutcome, 'abandoned'>
): void => {
  for (const [finding, count] of noteCounts) {
    const isDeclined =
      finding.outcome === 'recorded' &&
      finding.notes.slice(count).some((note) => note.startsWith('cannot_fix:'));
    const isAbandoned = abandoned !== undefined && finding.outcome === 'open';

    if (
      finding.isDirectionPastReach === true &&
      (isDeclined || isAbandoned) &&
      isLoopAuthoredMinor(context, finding)
    ) {
      finding.notes.push(PAST_REACH_NOTE);
    }

    delete finding.isDirectionPastReach;
  }
};

/** Runs one fix of `findings` and holds out the security tests it could not pass. */
export const fixAndHold = async (
  flow: FixFlow,
  label: string,
  findings: readonly Finding[]
): Promise<FixOutcome> => {
  const noteCounts = new Map(
    findings.map((finding) => [finding, finding.notes.length])
  );
  const fix = await flow.steps.runFix(flow.context, label, findings, {
    beforeFixer: async (targets) => parkOnBadDirection(flow, targets),
  });

  notePastReach(flow.context, noteCounts, fix);
  flow.heldOut.push(...fix.heldOut);

  return fix;
};

// Whether `rest` holds a finding that could park a fix it shares with authored
// Minors: outside the full loop, a prose-check one too.
const needsOwnFix = ({loop}: FlowContext, rest: readonly Finding[]): boolean =>
  loop === undefined ?
    openFindings(rest).some(
      (finding) => isCriticalOrMajor(finding) || finding.source === PROSE_SOURCE
    )
  : confirmedFindings(rest).length > 0;

/**
 * One round's fix. An authored Minor goes in its own fix after the round's
 * other one (`needsOwnFix`), so an overrun of a Minor's scope budget that does
 * not separate abandons only the Minors' fix. When the first fix is
 * abandoned the bound stops on that abandon as it would with no Minors in the
 * round: the PR review's fix, in the flows that run one, retries them.
 */
export const fixRound = async (
  flow: FixFlow,
  label: string,
  findings: readonly Finding[]
): Promise<FixOutcome> => {
  const minors = authoredOpenMinors(flow.context, findings);
  const rest = findings.filter((finding) => !minors.includes(finding));

  if (minors.length === 0 || !needsOwnFix(flow.context, rest)) {
    return fixAndHold(flow, label, findings);
  }

  const first = await fixAndHold(flow, label, rest);

  if (first.abandoned !== undefined) return first;

  const second = await fixAndHold(flow, `${label}-minors`, minors);

  if (!first.isCommitted) return second;

  return second.isCommitted ?
      {
        ...second,
        before: first.before,
        heldOut: [...first.heldOut, ...second.heldOut],
      }
    : {...first, heldOut: [...first.heldOut, ...second.heldOut]};
};

// The findings no earlier run already judged worth fixing.
export const unjudged = (
  context: FlowContext,
  findings: readonly Finding[]
): Finding[] =>
  findings.filter((finding) => !isCarriedJudged(context, finding));

// The findings this run may spend a fix or a ruling on.
export const confirmedForRepair = (
  context: FlowContext,
  findings: readonly Finding[]
): Finding[] => confirmedFindings(withoutReportedSiblings(context, findings));

// Settles what needs no ruling before the challengers, so none rules on a
// sibling left alone or on a finding a person already accepted as over budget
// or as a requirement conflict.
export const challenge = async (
  {context, steps}: Flow,
  findings: readonly Finding[]
): Promise<void> => {
  recordUnchangedSiblings(context, findings);
  settleAcceptedOverBudget(settlingAccepts(context.state), findings);
  settleAcceptedConflicts(context.state.headAccepts ?? [], findings);
  await steps.challengeFindings(context, findings, {settleConflicts});
};

// `found` adds to a review's findings the ones its re-reports reopened (that fix
// did not hold) or raised to Critical or Major. A reopened one that this run
// sent to a fix, or that an earlier run challenged and sent to a fix, is not
// challenged again, so
// only the new and the raised are; a Minor was never challenged, so a reopened
// one that is raised is too, as is a settled one the raise reopened.
export const withReopened = async (
  context: FlowContext,
  review: () => Promise<Finding[]>
): Promise<{found: Finding[]; unchallenged: Finding[]}> => {
  const {findings} = context.state;
  const fixed = findings.filter((finding) => finding.outcome === 'fixed');
  const openMinors = openFindings(findings).filter(
    (finding) => !isCriticalOrMajor(finding)
  );
  const fixedMinors = fixed.filter((finding) => !isCriticalOrMajor(finding));
  const settled = findings.filter(
    (finding) => finding.outcome !== 'open' && finding.outcome !== 'fixed'
  );
  const added = foldTriedMinors(context, await review());
  const unchallenged = [
    ...[...openMinors, ...openFindings(fixedMinors)].filter(isCriticalOrMajor),
    ...openFindings(settled),
    ...added,
  ];

  return {
    found: [...new Set([...openFindings(fixed), ...unchallenged])],
    unchallenged: unjudged(context, unchallenged),
  };
};

/** Reviews what `fix` committed and challenges what the review raised. */
export const reviewFix = async (
  flow: Flow,
  step: string,
  fix: FixOutcome
): Promise<Finding[]> => {
  const {range, scope} = fixReviewRange(flow.context, step, fix);
  const {found, unchallenged} = await withReopened(flow.context, async () =>
    flow.steps.runReview(
      flow.context,
      {label: 'Fix review', scope, step},
      range
    )
  );

  await challenge(flow, unchallenged);

  return found;
};

// A redirect buys one fix and one fix review; a confirmed Critical or Major
// after it parks, with no second judging. It fixes none of its Minors: the full
// loop defers the authored ones, since no fix review is left to check their fix,
// and none is left after the last fix round either. In the specialist flow an
// authored one stays open for the PR review's fix, or is recorded when that has
// run.
const followRedirect = async (
  flow: Flow,
  {approach, finding}: {approach: string; finding: Finding},
  raisedIn: RaisedIn
): Promise<void> => {
  const label = `judge-redirect-${publicStem(flow.context, finding)}`;

  redirectFinding(finding, approach);

  // Those the judge's park would have offered: this fix's own are not.
  const judged = new Set(standingSecurityTests(flow.context));
  const fix = await fixAndHold(flow, label, [finding]);

  if (!fix.isCommitted) {
    const offered = offeredAlone(flow.context, finding, judged);

    if (isProtectedCritical(finding)) parkProtectedCritical(offered);

    throw park(
      `the judge's redirect for ${publicName(finding)} committed nothing`,
      offered
    );
  }

  if (isProtectedCritical(finding)) parkProtectedCritical([finding]);

  const found = await reviewFix(flow, `${label}-fix-review`, fix);

  deferByDriver(
    flow.context,
    authoredOpenMinors(flow.context, found),
    raisedIn
  );

  // A re-report that reopens `finding` puts it in `found` too.
  const standing = confirmedFindings([...new Set([...found, finding])]);
  const [stands] = standing;

  if (stands !== undefined) {
    throw park(
      `a confirmed ${stands.severity} stands after the judge's redirect: ${publicName(stands)}`,
      standing
    );
  }
};

// Every confirmed Critical or Major left at the cap goes to the judge, who
// can refute it with evidence, redirect the repair once, or park; never
// accept it. `raisedIn` places a redirect's fix review in the loop.
export const judgeStanding = async (
  flow: Flow,
  why: string,
  raisedIn: RaisedIn
): Promise<void> => {
  const {context, heldOut, isParkHeld, steps} = flow;
  const candidates = [...new Set([...context.state.findings, ...heldOut])];

  heldOut.length = 0;
  parkProtectedCritical(candidates.filter(isProtectedCritical));

  const standing = confirmedForRepair(context, candidates);

  for (const finding of standing) {
    // A redirect edits the tree the next ruling reads, and an earlier
    // redirect may already have settled this finding.
    if (finding.outcome === 'open') {
      // eslint-disable-next-line no-await-in-loop -- each ruling reads the tree the previous redirect left
      const ruling = await steps.judgeFinding(context, finding, why);

      if (ruling.decision === 'park') {
        // Published; a security finding's reasoning describes the open hole.
        throw explainedPark(
          finding.isSecurity ?
            'the judge parked a security finding (reasoning recorded locally)'
          : `the judge parked ${finding.id}: ${ruling.reasoning}`.slice(0, 300),
          [finding]
        );
      }

      if (ruling.decision === 'refute') {
        finding.outcome = 'refuted';
        const reason = firstSentence(ruling.reasoning);

        finding.refutation = {by: 'Judge', reason};
      } else {
        // eslint-disable-next-line no-await-in-loop -- a redirect's fix and review must finish before the next ruling
        await followRedirect(
          flow,
          {approach: ruling.approach, finding},
          raisedIn
        );
      }
    }
  }

  // The redirects above are the last retry of anything this bound fixed,
  // unless the caller holds the park for a later fix round that retries it.
  if (isParkHeld !== true) parkOnDiscardedTest(context);
};
