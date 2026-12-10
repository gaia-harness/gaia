/**
 * The default audit: one review against the brief, one fix of what it
 * raised, then the final gate with at most one repair, one worthiness pass
 * and the CI wait. No fix reviews, judge or PR review. After the fix, a
 * challenger takes one look at each non-security Major still open on a
 * protected path; a refute or downgrade removes only that finding's reason
 * to escalate. Then the specialist-audit signal decides whether the
 * specialist audit is offered; unattended, a fired signal runs the specialist
 * flow on top of the default fix instead of the default tail, since nobody is
 * there to be offered it.
 */
import {challengeFindings, confirmedFindings} from './challenge.js';
import {waitForCi} from './ci.js';
import {parkOnDiscardedTest} from './discarded-test.js';
import {isProtectedPath} from './fix-commit.js';
import {repairFinalGate, runFix} from './fix.js';
import {flowSteps} from './flow-steps.js';
import {parkOnLeftovers, settleLeftovers} from './leftover-settle.js';
import {AuditStop} from './model.js';
import {runProseCheck} from './prose-check.js';
import {runReview} from './review.js';
import {runFlow} from './run.js';
import {firstReviewRange} from './scoped-review.js';
import {specialistAuditSignal} from './signal.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {runWorthiness} from './worthiness.js';

/** The steps the default flow orders; vitest swaps in fakes. */
export type DefaultFlowSteps = {
  challengeFindings: typeof challengeFindings;
  isProtectedPath: typeof isProtectedPath;
  repairFinalGate: typeof repairFinalGate;
  runFix: typeof runFix;
  runProseCheck: typeof runProseCheck;
  runReview: typeof runReview;
  runSpecialistFlow: typeof runFlow;
  runWorthiness: typeof runWorthiness;
  specialistAuditSignal: typeof specialistAuditSignal;
  waitForCi: typeof waitForCi;
};

const defaultFlowSteps: DefaultFlowSteps = {
  challengeFindings,
  isProtectedPath,
  repairFinalGate,
  runFix,
  runProseCheck,
  runReview,
  runSpecialistFlow: runFlow,
  runWorthiness,
  specialistAuditSignal,
  waitForCi,
};

// The default bound: one repair for the final gate, where the specialist
// flow allows one per failing step and two in all.
const DEFAULT_FINAL_GATE_REPAIRS = 1;

const escalate = async (
  context: FlowContext,
  steps: DefaultFlowSteps,
  reasons: readonly string[]
): Promise<void> => {
  const reason = `audit, then specialist: ${reasons.join('; ')}`;

  logEvent(context, {kind: 'escalated', reasons});

  // The default run planned its delta before anyone knew a specialist would
  // run, and a specialist has read nothing a default run reviewed.
  const {state} = context;
  const {tier} = state;

  if (tier !== undefined && tier.tier !== 'full' && !tier.isSpecialistSeed) {
    const widened = {
      ...(tier.prReviewSince === undefined ?
        {}
      : {prReviewSince: tier.prReviewSince}),
      reason: 'escalated from a record no specialist audit wrote',
      tier: 'full',
    } as const;

    state.tier = widened;
    // Not the whole scope: its paths and findings would bloat the event log.
    logEvent(context, {
      ancestor: widened.prReviewSince?.ancestor,
      kind: 'tier',
      reason: widened.reason,
      tier: widened.tier,
    });
  }

  await steps.runSpecialistFlow(context, {
    ...flowSteps,
    routeAudit: () => ({reason, route: 'specialist'}),
  });
};

// A run that will park parks before the wait; otherwise one fix for the
// failures the audit introduced, one more wait, and still red parks.
const defaultCi = async (
  context: FlowContext,
  steps: DefaultFlowSteps
): Promise<void> => {
  parkOnLeftovers(context);

  const first = await steps.waitForCi(context);

  if (first.kind === 'green') return;

  const fix = await steps.runFix(context, 'ci', first.findings);

  parkOnDiscardedTest(context);
  await steps.runProseCheck(context, fix.before);
  parkOnDiscardedTest(context);

  const second = await steps.waitForCi(context);

  if (second.kind === 'new-failures') {
    throw new AuditStop(
      'parked',
      `CI red: ${second.findings[0]?.summary ?? 'a required check'}`
    );
  }
};

// A refute must cite `file:line`, since it throws the finding out with no
// human review.
const challengeProtectedMajors = async (
  context: FlowContext,
  steps: DefaultFlowSteps
): Promise<void> => {
  const protectedMajors = confirmedFindings(context.state.findings).filter(
    (finding) =>
      !finding.isSecurity &&
      finding.severity === 'Major' &&
      steps.isProtectedPath(context, finding.file)
  );

  if (protectedMajors.length === 0) return;

  logEvent(context, {
    count: protectedMajors.length,
    kind: 'protected-major-challenge',
  });

  // A requirement conflict parks naming no finding, so a person is offered
  // nothing to accept and the Major still parks the audit.
  await steps.challengeFindings(context, protectedMajors, {
    isCitationRequired: true,
  });
};

/** Runs the default audit after the brief; returns on clean and throws to stop. */
export const runDefaultFlow = async (
  context: FlowContext,
  steps: DefaultFlowSteps = defaultFlowSteps
): Promise<void> => {
  context.state.route = 'default';
  context.state.routeReason = 'one review, one fix, one gate';
  logEvent(context, {kind: 'route', route: 'default'});

  // Its own step name: an escalated specialist flow runs its own `review`
  // step, whose call files would otherwise overwrite these.
  const {range, scope} = firstReviewRange(context);
  const findings = await steps.runReview(
    context,
    {label: 'Review', scope, step: 'first-review'},
    range
  );
  const open = findings.filter((finding) => finding.outcome === 'open');

  if (open.length > 0) await steps.runFix(context, 'review', open);

  // The challenger runs in every mode, before the signal is read, so a
  // requirement conflict or interruption stops the run before any escalation.
  // Only an unattended run can escalate to a specialist flow that retries the
  // findings and can re-prove a discarded security test; an attended run
  // parks on it now rather than after the challenger's model calls, and
  // keeps that reason when the challenger would also have stopped it.
  if (!context.isUnattendedAutonomy) parkOnDiscardedTest(context);

  await challengeProtectedMajors(context, steps);

  const signal = steps.specialistAuditSignal(context, findings);

  context.state.specialistAuditSignal = signal;
  logEvent(context, {kind: 'specialist-audit-signal', ...signal});

  if (signal.isFired && context.isUnattendedAutonomy) {
    await escalate(context, steps, signal.reasons);

    return;
  }

  context.state.routeReason =
    signal.isFired ?
      `specialist audit offered: ${signal.reasons.join('; ')}`
    : 'specialist audit not offered: no signal fired';

  // Nothing in the default flow retries a fix, so each fix is checked at once.
  parkOnDiscardedTest(context);
  await steps.repairFinalGate(context, DEFAULT_FINAL_GATE_REPAIRS);
  parkOnDiscardedTest(context);
  await steps.runProseCheck(context, context.preAuditHead);
  parkOnDiscardedTest(context);
  await steps.runWorthiness(context);
  await defaultCi(context, steps);
  settleLeftovers(context);
};
