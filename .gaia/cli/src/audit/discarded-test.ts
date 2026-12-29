/**
 * Held-out security tests an abandoned fix reset away: marking the findings
 * they proved, clearing the mark when a later fix re-proves them, and parking
 * on any that stay unproven.
 */
import {AuditStop} from './audit-stop.js';
import type {FixSession} from './fix-session.js';
import {authoredOpenMinors} from './minor-rubric.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';

/**
 * Marks a park as on findings to fix for the stop (`stop-rule.ts`), where the
 * findings it lists cannot say so. It offers nothing more for an accept.
 */
export const findingsPark = (stop: AuditStop): AuditStop =>
  Object.assign(stop, {isOnFindings: true});

export const isFindingsPark = (stop: AuditStop): boolean =>
  'isOnFindings' in stop;

/**
 * For an abandoned fix: the reset took its held-out tests out of the tree, so
 * the findings they raised are recorded and never go to the judge. The hole
 * each test proved is still in the branch, so the mark keeps the audit from
 * ending clean.
 */
export const discardHeldOut = (
  session: FixSession,
  targets: readonly Finding[]
): void => {
  for (const finding of session.heldOut) {
    finding.outcome = 'recorded';
    finding.discardedTestTargets = targets.map((target) => target.id);
  }

  session.heldOut.length = 0;
};

/**
 * For a committed fix: a discarded hole counts as closed only when this fix
 * fixed every finding the abandoned one targeted and its own security tests
 * all pass. A fix that wrote none proves nothing about the hole.
 */
export const clearReprovenTests = (
  session: FixSession,
  targets: readonly Finding[]
): void => {
  if (session.securityPaths.length === 0 || session.heldOut.length > 0) return;

  const fixed = new Set(
    targets
      .filter((target) => target.outcome === 'fixed')
      .map((target) => target.id)
  );

  for (const finding of session.context.state.findings) {
    if (finding.discardedTestTargets?.every((id) => fixed.has(id)) === true) {
      delete finding.discardedTestTargets;
    }
  }
};

/**
 * Parks on a discarded hole no later fix re-proved. Call it at each point
 * after which no step retries the findings: earlier would park before a retry
 * can re-prove the hole, later spends a gate or CI wait first.
 */
export const parkOnDiscardedTest = (context: FlowContext): void => {
  const unproven = context.state.findings.find(
    (finding) => finding.discardedTestTargets !== undefined
  );

  if (unproven === undefined) return;

  // The park reason is published, so the id stays in the local log.
  logEvent(context, {finding: unproven.id, kind: 'security-test-discarded'});

  throw findingsPark(
    new AuditStop(
      'parked',
      'an abandoned fix discarded a failing security test (recorded locally)'
    )
  );
};

/**
 * True when every discarded security test stands on authored Minors the last
 * round will take again, so none of them can be parked on yet.
 */
export const isRetryPending = (context: FlowContext): boolean => {
  const unproven = context.state.findings.filter(
    (finding) => finding.discardedTestTargets !== undefined
  );

  if (unproven.length === 0) return false;

  const retried = new Set(
    authoredOpenMinors(context, context.state.findings).map(({id}) => id)
  );

  return unproven.every(({discardedTestTargets}) =>
    discardedTestTargets?.every((id) => retried.has(id))
  );
};
