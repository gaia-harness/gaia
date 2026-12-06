/**
 * The default audit: one review against the brief, one fix of what it
 * raised, then the final gate with at most one repair, one worthiness pass
 * and the CI wait. No challengers, fix reviews, judge or PR review. After the
 * fix, the full-audit signal decides whether the full audit is offered;
 * unattended, a fired signal runs the full flow on top of the slim fix
 * instead of the slim tail, since nobody is there to be offered it.
 */
import {waitForCi} from './ci.js';
import {repairFinalGate, runFix} from './fix.js';
import {AuditStop} from './model.js';
import {runReview} from './review.js';
import {flowSteps, runFlow, settleLeftovers} from './run.js';
import {fullAuditSignal} from './signal.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {runWorthiness} from './worthiness.js';

/** The steps the slim flow orders; vitest swaps in fakes. */
export type SlimSteps = {
  fullAuditSignal: typeof fullAuditSignal;
  repairFinalGate: typeof repairFinalGate;
  runFix: typeof runFix;
  runFullFlow: typeof runFlow;
  runReview: typeof runReview;
  runWorthiness: typeof runWorthiness;
  waitForCi: typeof waitForCi;
};

const slimSteps: SlimSteps = {
  fullAuditSignal,
  repairFinalGate,
  runFix,
  runFullFlow: runFlow,
  runReview,
  runWorthiness,
  waitForCi,
};

// The slim bound: one repair for the final gate, where the full flow allows
// one per failing step and two in all.
const SLIM_FINAL_GATE_REPAIRS = 1;

const escalate = async (
  context: FlowContext,
  steps: SlimSteps,
  reasons: readonly string[]
): Promise<void> => {
  const reason = `slim, then full: ${reasons.join('; ')}`;

  logEvent(context, {kind: 'escalated', reasons});
  await steps.runFullFlow(context, {
    ...flowSteps,
    routeAudit: () => ({reason, route: 'full'}),
  });
};

// One fix for the failures the audit introduced, one more wait; still red
// parks.
const slimCi = async (
  context: FlowContext,
  steps: SlimSteps
): Promise<void> => {
  const first = await steps.waitForCi(context);

  if (first.kind === 'green') return;

  await steps.runFix(context, 'ci', first.findings);

  const second = await steps.waitForCi(context);

  if (second.kind === 'new-failures') {
    throw new AuditStop(
      'parked',
      `CI red: ${second.findings[0]?.summary ?? 'a required check'}`
    );
  }
};

/** Runs the slim audit after the brief; returns on clean and throws to stop. */
export const runSlimFlow = async (
  context: FlowContext,
  steps: SlimSteps = slimSteps
): Promise<void> => {
  context.state.route = 'slim';
  context.state.routeReason = 'one review, one fix, one gate';
  logEvent(context, {kind: 'route', route: 'slim'});

  // Its own step name: an escalated full flow runs its own `review` step,
  // whose call files would otherwise overwrite these.
  const findings = await steps.runReview(
    context,
    'slim-review',
    `${context.base}...HEAD`
  );
  const open = findings.filter((finding) => finding.outcome === 'open');

  if (open.length > 0) await steps.runFix(context, 'review', open);

  const signal = steps.fullAuditSignal(context, findings);

  context.state.fullAuditSignal = signal;
  logEvent(context, {kind: 'full-audit-signal', ...signal});

  if (signal.isFired && context.isUnattendedAutonomy) {
    await escalate(context, steps, signal.reasons);

    return;
  }

  context.state.routeReason =
    signal.isFired ?
      `full audit offered: ${signal.reasons.join('; ')}`
    : 'full audit not offered: no signal fired';

  await steps.repairFinalGate(context, SLIM_FINAL_GATE_REPAIRS);
  await steps.runWorthiness(context);
  await slimCi(context, steps);
  settleLeftovers(context);
};
