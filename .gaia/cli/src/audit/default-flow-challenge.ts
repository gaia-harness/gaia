/** What the default audit does with a protected Major after its first fix. */
import {AuditStop} from './audit-stop.js';
import {confirmedFindings, publicName} from './challenge.js';
import {VERDICT_TEXT_LIMIT} from './citation.js';
import type {DefaultFlowSteps} from './default-flow.js';
import {settleConflicts} from './judge.js';
import {isHeldAsSecurity} from './run-security.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';

// A refute must cite `file:line`, since it throws the finding out with no
// human review.
export const challengeProtectedMajors = async (
  context: FlowContext,
  steps: DefaultFlowSteps
): Promise<void> => {
  const protectedMajors = confirmedFindings(context.state.findings).filter(
    (finding) =>
      !isHeldAsSecurity(context.state.findings, finding) &&
      finding.severity === 'Major' &&
      steps.isProtectedPath(context, finding.file)
  );

  if (protectedMajors.length === 0) return;

  logEvent(context, {
    count: protectedMajors.length,
    kind: 'protected-major-challenge',
  });

  await steps.challengeFindings(context, protectedMajors, {
    isCitationRequired: true,
    settleConflicts,
  });
};

// A judge redirect on a conflict sets a repair only a fix applies, and the
// default flow's fix round ran before the challenger: the run parks on it with
// the repair named for a person. An escalated specialist flow fixes it instead.
export const parkOnRedirect = (context: FlowContext): void => {
  const redirected = confirmedFindings(context.state.findings).filter(
    (finding) =>
      finding.challenger === 'requirement-conflict' &&
      finding.direction !== undefined
  );
  const [first] = redirected;

  if (first === undefined) return;

  throw new AuditStop(
    'parked',
    `the judge redirected the ${first.severity} finding ${publicName(first)}, which the audit fixes only once: ${first.isSecurity ? 'the repair is recorded locally' : (first.direction ?? '').slice(0, VERDICT_TEXT_LIMIT)}`,
    redirected
  );
};
