/**
 * The prose tier: a rerun after a clean record whose every change since it is
 * proven prose only. No code review runs: the prose loop checks the changes
 * with their neighbours, a prose-only fixer repairs what it finds, each fix
 * is proven prose only again before it commits, and the CI wait follows.
 * Anything the loop cannot settle with prose parks for the full audit.
 */
import {waitForCi} from './ci.js';
import {parkOnLeftovers, settleLeftovers} from './leftover-settle.js';
import {park, proseLoop} from './prose-check.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';

/** The steps the prose tier orders; vitest swaps in fakes. */
export type ProseTierSteps = {
  proseLoop: typeof proseLoop;
  waitForCi: typeof waitForCi;
};

const proseTierSteps: ProseTierSteps = {proseLoop, waitForCi};

/** Runs the prose tier the plan chose; returns on clean and throws to stop. */
export const runProseTier = async (
  context: FlowContext,
  steps: ProseTierSteps = proseTierSteps
): Promise<void> => {
  const plan = context.state.tier;

  if (plan?.tier !== 'prose') throw new Error('the plan is not the prose tier');

  context.state.route = 'default';
  context.state.routeReason = plan.reason;
  logEvent(context, {kind: 'route', route: 'default', tier: 'prose'});

  // Each fix passed the prose gate and proved itself prose only
  // (`fixTreeChecks`) before it committed, so the loop's gate has nothing left.
  await steps.proseLoop(context, {
    gate: async () => {},
    range: `${plan.ancestor}..HEAD`,
    stem: 'prose-tier',
  });

  parkOnLeftovers(context);

  const ci = await steps.waitForCi(context);

  if (ci.kind !== 'green') {
    throw park(
      `CI red on a prose-only change, which needs the full audit: ${ci.findings[0]?.summary ?? 'a required check'}`
    );
  }

  // Set only here: a run that stopped above leaves the head unreviewed, so the
  // next one audits in full, as the park reasons say.
  context.state.isReviewed = true;
  // The prose fixes were proven prose only and checked, so none is left unread.
  context.state.isFixUnreviewed = false;
  context.state.unreadFixIds = [];
  settleLeftovers(context);
};
