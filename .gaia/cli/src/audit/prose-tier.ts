/**
 * The prose tier: every change since a clean record is non-instruction
 * Markdown proven prose only, so no code review runs. The final gate, the
 * prose check over the changes (its fixes take a fix review, as any fix
 * does), then the CI wait.
 */
import {settlingAccepts} from './accept-settle.js';
import {authoredLines} from './authored-lines.js';
import {flowSteps} from './flow-steps.js';
import type {FlowSteps} from './flow-steps.js';
import {settleCarriedLeftovers, settleLeftovers} from './leftover-settle.js';
import {standingPriorFindings} from './parked-minors.js';
import {ciPath, proseCheck, reviewOnce} from './run.js';
import type {Flow} from './run.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';

/** Runs the prose tier the plan chose; returns on clean and throws to stop. */
export const runProseTier = async (
  context: FlowContext,
  steps: FlowSteps = flowSteps
): Promise<void> => {
  const plan = context.state.tier;

  if (plan?.tier !== 'prose') throw new Error('the plan is not the prose tier');

  const flow: Flow = {context, heldOut: [], steps};

  context.state.route = 'default';
  context.state.routeReason = plan.reason;
  logEvent(context, {kind: 'route', route: 'default'});

  await reviewOnce(flow, 'final-gate', await steps.repairFinalGate(context));
  await proseCheck(flow, 'prose', plan.ancestor);
  context.state.reviewedHead = context.preAuditHead;
  await ciPath(flow);
  settleLeftovers(context);
  // No code review ran, so what the earlier run left in the code still stands
  // and keeps its row. Nothing judges it again either, so an accept whose cited
  // file changed still settles it.
  settleCarriedLeftovers(
    context.state,
    standingPriorFindings(plan.priorFindings, context.state.findings),
    {
      accepts: [
        ...settlingAccepts(context.state),
        ...(context.state.everyAccept ?? []).filter(
          ({finding, isLocationChanged}) =>
            isLocationChanged === true && finding.isConflict !== true
        ),
      ],
      isAuthored: authoredLines(context),
    }
  );
};
