import {prReviewPath} from './bounded-rounds.js';
/** The stages a cut-short park still owes once a person accepted its findings. */
import {flowSteps} from './flow-steps.js';
import type {FlowSteps} from './flow-steps.js';
import {
  parkedDescriptionFindings,
  parkedIds,
  parkedLeftovers,
  parkedStanding,
} from './parked-minors.js';
import type {Flow} from './run-repair.js';
import {finishFlow} from './run.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {newSuiteState} from './suite.js';
import {carryWithheldDeferred} from './withheld-carry.js';
import {carryLeftovers} from './worthiness-recorded.js';

const markCarriedIn = (finding: Finding): Finding => ({
  ...finding,
  isCarriedIn: true,
});

/**
 * The rerun after a person accepted every finding of a park that cut the flow
 * short: the PR review over the whole pull request and everything after it,
 * whichever flow parked, since either may have stopped before its final gate.
 */
export const runStagesAfterAcceptedPark = async (
  context: FlowContext,
  steps: FlowSteps = flowSteps
): Promise<void> => {
  const flow: Flow = {
    context: {...context, suite: newSuiteState()},
    heldOut: [],
    steps,
  };

  context.state.route = 'specialist';
  context.state.routeReason =
    'a person accepted every finding the last park stopped on; the stages it cut short run now';
  logEvent(context, {kind: 'route', route: 'specialist'});
  const {state} = context;
  const carried = parkedStanding(context).map(markCarriedIn);
  const described = parkedDescriptionFindings(context).map(markCarriedIn);

  state.findings.push(...carried, ...described);
  state.parkedIds = [
    ...parkedIds(context),
    ...(state.everyAccept ?? []).map(({finding}) => finding.id),
  ];

  // No stage reliably raises the parked run's other leftovers again.
  carryLeftovers(state, parkedLeftovers(context));

  try {
    await carryWithheldDeferred(context, async () => {
      await prReviewPath(flow, carried);
      await finishFlow(flow);
    });
  } finally {
    // The PR review read the description as it stands now, so what it raised
    // replaces what the parked run did.
    if (state.hasPrReviewRun === true) {
      state.findings = state.findings.filter(
        (finding) => !described.includes(finding)
      );
    }
  }
};
