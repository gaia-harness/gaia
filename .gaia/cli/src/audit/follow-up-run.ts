/** How `auditFlow` takes a follow-up check (`follow-up.ts`), and what the check shares with the run it may hand on. */
import {carryFixBreaks} from './carried-breaks.js';
import {runKeepingPlaywrightOwed} from './fix-final-gate.js';
import {followUpPlan, settleByFollowUp} from './follow-up-flow.js';
import {planFollowUp} from './follow-up.js';
import type {FollowUp} from './follow-up.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import type {PlanOptions} from './tier.js';

/** Logs the planned tier. The start event is written before any plan exists. */
export const logTier = (context: FlowContext): void => {
  const {tier} = context.state;

  logEvent(context, {
    kind: 'stage',
    reason: tier?.reason ?? 'the stages an accepted park cut short',
    stage: 'tier',
    tier: tier?.tier ?? 'full',
    ...(tier === undefined || tier.tier === 'full' ?
      {}
    : {ancestor: tier.ancestor}),
  });
};

/** `carryFixBreaks`, unless a follow-up check of this run did it already. */
export const carryBreaksOnce = (context: FlowContext): void => {
  const {state} = context;

  if (state.carriedBreaks !== undefined) return;

  const own = new Set(state.findings);

  try {
    carryFixBreaks(context);
  } finally {
    // A park from that call still publishes them.
    for (const finding of state.findings) {
      if (!own.has(finding)) finding.isCarriedIn = true;
    }
  }
};

/** The follow-up check this run may take, before its first model call; undefined when it takes none. */
export const findFollowUp = (
  context: FlowContext,
  options: PlanOptions
): FollowUp | undefined => {
  const planned = planFollowUp(context, options);

  if (planned.ok) return planned.followUp;

  logEvent(context, {kind: 'follow-up-refused', reason: planned.why});

  return undefined;
};

type Asked = {
  /** What a run still has to pass once its flow is through. */
  finish: () => Promise<void>;
  followUp: FollowUp | undefined;
};

const isSettled = async (
  context: FlowContext,
  {finish, followUp}: Asked & {followUp: FollowUp}
): Promise<boolean> => {
  context.state.tier = followUpPlan(context, followUp);
  logTier(context);

  // Its check of a requirement claim reads the brief, which a settled run has none of.
  if (followUp.kind === 'review') carryBreaksOnce(context);

  const isDone = await runKeepingPlaywrightOwed(context, async (kept) =>
    settleByFollowUp(kept, followUp)
  );

  if (isDone) await finish();

  return isDone;
};

/** Whether the check ended the run with no model call. */
export const isSettledWithoutReview = async (
  context: FlowContext,
  {finish, followUp}: Asked
): Promise<boolean> =>
  followUp?.kind === 'settled' && isSettled(context, {finish, followUp});

/** Whether the check ended the run with one review of the new changes. */
export const isSettledByReview = async (
  context: FlowContext,
  {finish, followUp}: Asked
): Promise<boolean> =>
  followUp?.kind === 'review' && isSettled(context, {finish, followUp});
