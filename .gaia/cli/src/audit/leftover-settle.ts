/** What the audit's bound leaves open: parked when Critical or Major, recorded for a person otherwise. */
import {publicName} from './challenge.js';
import {parkOnDiscardedTest} from './discarded-test.js';
import {AuditStop} from './model.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor} from './state.js';

/** A confirmed Critical whose only fix edits a protected path. */
export const isProtectedCritical = (finding: Finding): boolean =>
  finding.outcome === 'protected' && finding.severity === 'Critical';

/** Parks on the first of `findings`, a protected Critical, when there is one. */
export const parkProtectedCritical = (findings: readonly Finding[]): void => {
  const [first] = findings;

  if (first === undefined) return;

  throw new AuditStop(
    'parked',
    `${publicName(first)}: a confirmed Critical whose only fix edits a protected path`,
    findings
  );
};

/**
 * Whatever is still open after the bound is recorded for a person, never
 * waved through: a Critical or Major left open parks.
 */
export const settleLeftovers = (context: FlowContext): void => {
  const protectedCriticals = context.state.findings.filter(isProtectedCritical);

  parkProtectedCritical(protectedCriticals);

  const leftOpen = context.state.findings.filter(
    (finding) => finding.outcome === 'open' && isCriticalOrMajor(finding)
  );
  const [first] = leftOpen;

  if (first !== undefined) {
    throw new AuditStop(
      'parked',
      `a confirmed ${first.severity} was left open: ${publicName(first)}`,
      leftOpen
    );
  }

  parkOnDiscardedTest(context);

  for (const finding of context.state.findings) {
    if (finding.outcome === 'open') finding.outcome = 'recorded';

    if (
      !finding.isSecurity &&
      ['polish', 'protected', 'recorded'].includes(finding.outcome)
    ) {
      context.state.leftovers.push({
        class: `audit-${finding.outcome}`,
        line: finding.line ?? 0,
        path: finding.file || '-',
        summary: finding.summary,
      });
    }
  }
};
