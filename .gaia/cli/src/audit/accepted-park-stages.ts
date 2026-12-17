/** The stages a cut-short park still owes once a person accepted its findings. */
import {flowSteps} from './flow-steps.js';
import type {FlowSteps} from './flow-steps.js';
import {
  parkedDescriptionFindings,
  parkedLeftovers,
  parkedStanding,
  withRestoredLeftovers,
} from './parked-minors.js';
import type {Flow} from './run-repair.js';
import {finishFlow, prReviewPath} from './run.js';
import type {FlowContext} from './state.js';
import {logEvent, PR_BODY_FILE} from './state.js';

/**
 * The rerun after a person accepted every finding of a park that cut the flow
 * short: the PR review over the whole pull request and everything after it,
 * whichever flow parked, since either may have stopped before its final gate.
 */
export const runStagesAfterAcceptedPark = async (
  context: FlowContext,
  steps: FlowSteps = flowSteps
): Promise<void> => {
  const flow: Flow = {context, heldOut: [], steps};

  context.state.route = 'specialist';
  context.state.routeReason =
    'a person accepted every finding the last park stopped on; the stages it cut short run now';
  logEvent(context, {kind: 'route', route: 'specialist'});
  const {state} = context;
  const carried = parkedStanding(context);
  const described = parkedDescriptionFindings(context);

  // Held from the start, so no finding this run raises takes the id of one.
  state.findings.push(...carried, ...described);

  try {
    // No stage reliably raises the parked run's other leftovers again, so they
    // come from its record.
    await withRestoredLeftovers(state, parkedLeftovers(context), async () => {
      await prReviewPath(flow, carried);
      await finishFlow(flow);
    });
  } finally {
    // One entry for a description finding this run raised again.
    state.findings = state.findings.filter(
      (finding) =>
        !described.includes(finding) ||
        !state.findings.some(
          (raised) =>
            !described.includes(raised) &&
            raised.file === PR_BODY_FILE &&
            raised.summary === finding.summary
        )
    );
  }
};
