/**
 * The prose tier: every change since a clean record is Markdown proven prose
 * only, neither instruction prose (`instructionProseFor`) nor a page whose
 * steps Claude executes, or the whole branch is a wiki wording change, so no
 * code review runs. The final gate, the prose check over the changes (its fixes
 * take a fix review, as any fix does), a worthiness pass when a fix moved HEAD,
 * then the CI wait. On a whole branch, a sentence the pull request wrote that is
 * false, or that contradicts another, parks the run when no fix settled it.
 */
import {recordedAccepts, settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {authoredLines} from './authored-lines.js';
import {reviewOnce} from './bounded-rounds.js';
import {checkingWording} from './false-wording.js';
import {flowSteps} from './flow-steps.js';
import type {FlowSteps} from './flow-steps.js';
import {settleCarriedLeftovers, settleLeftovers} from './leftover-settle.js';
import {standingPriorFindings} from './parked-minors.js';
import type {RecordFinding} from './record.js';
import {withCurrentRequirement} from './requirement-claim.js';
import type {Flow} from './run-repair.js';
import {markRunSecurity, runSecuritySet} from './run-security.js';
import {ciPath, proseCheck} from './run.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {gitText} from './step-helpers.js';
import {carryLeftovers} from './worthiness-recorded.js';

// No code review ran, so what the earlier run left in the code still stands
// and keeps its row. The record carries it forward and the summary labels
// its row `Carried`, unless this run holds a security finding, when the record
// does not. It is not this run's finding, so it never enters `state.findings`;
// that is also why it skips `settleLeftovers`, which settles and parks on
// `state.findings`: parking on a carried Critical or Major would change the
// verdict a run that reads no code reaches. What `settleLeftovers` does that still applies is done here: a
// carried finding the security set covers, by its file or its words, gets no
// public row, and one a person's accept settles gets no row, since the summary lists
// that accept as kept on its own.
export const settleStandingPriors = (
  context: FlowContext,
  priors: readonly RecordFinding[]
): void => {
  const accepts = settlingAccepts(context.state);
  const standing = markRunSecurity(
    standingPriorFindings(priors, context.state.findings),
    runSecuritySet(context.state.findings, recordedAccepts(context.state))
  ).filter(
    (finding) => !finding.isSecurity && !isAcceptedFinding(accepts, finding)
  );
  const uncounted: Finding[] = [];

  settleCarriedLeftovers(
    {findings: uncounted, leftovers: context.state.leftovers},
    standing,
    {accepts, isAuthored: authoredLines(context)}
  );
};

/** Runs the prose tier the plan chose; returns on clean and throws to stop. */
export const runProseTier = async (
  context: FlowContext,
  steps: FlowSteps = flowSteps
): Promise<void> => {
  const plan = context.state.tier;

  if (plan?.tier !== 'prose') throw new Error('the plan is not the prose tier');

  const flow: Flow = {context, heldOut: [], steps};
  // In the plan, since the summary and the record read the carried findings there.
  const priorFindings = plan.priorFindings.map((prior) =>
    withCurrentRequirement(context, prior)
  );

  context.state.tier = {...plan, priorFindings};

  context.state.route = 'default';
  context.state.routeReason = plan.reason;
  logEvent(context, {kind: 'route', route: 'default'});

  // No stage reliably raises the earlier run's other leftovers again.
  carryLeftovers(context.state, plan.leftovers ?? []);

  await reviewOnce(flow, 'final-gate', await steps.repairFinalGate(context));

  // Before the reviewed head is set, so the next run reads the branch again.
  await checkingWording(context, async () =>
    proseCheck(flow, 'prose', plan.ancestor)
  );

  context.state.reviewedHead = context.preAuditHead;

  // A fix above may have changed a test, and the merge gate refuses a changed
  // test with no line in the ledger, which this pass writes.
  if (gitText(context, 'rev-parse', 'HEAD') !== context.preAuditHead) {
    await steps.runWorthiness(context);
  }

  // The CI wait's own fix can write prose, which its check reads.
  await checkingWording(context, async () => ciPath(flow));

  await steps.recordPreexisting(context, context.state.findings);
  settleLeftovers(context);
  settleStandingPriors(context, priorFindings);
};
