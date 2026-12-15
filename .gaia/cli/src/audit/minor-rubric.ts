/**
 * The full loop's rule for a Minor on lines the pull request wrote: fixed in
 * the round that raised it, or deferred under a named criterion, never left
 * as an accepted residual. The driver decides the criteria it can read from
 * the run (3, 4, 5); the judge decides 1 and 2.
 */
import {isAcceptedFinding} from './accept.js';
import {publicName} from './challenge.js';
import {AuditStop} from './model.js';
import {LEFT_STANDING} from './review-scope.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, logEvent} from './state.js';

export const deferralCriteria = [1, 2, 3, 4, 5] as const;

/** Why a deferred Minor was not fixed in the run, and who decided. */
export type Deferral = {
  by: 'driver' | 'judge';
  criterion: DeferralCriterion;
  reason: string;
};

export type DeferralCriterion = (typeof deferralCriteria)[number];

export const deferralCriterionText = {
  1: 'a rare edge case, or it needs an unusual environment',
  2: 'the fix needs a design decision the issue did not make',
  3: 'the fix reaches past its scope budget, or into a protected path the unattended run may not edit',
  4: 'raised after the run had no fix round left, so fixing it would cost another audit run',
  5: "raised by the last fix review on an earlier finding's fix, with no fix review left to check its own",
} as const satisfies Record<DeferralCriterion, string>;

/**
 * Where in the loop a finding was raised: in a round whose fix is still to
 * come, by the last fix review the bound allows, or after the last fix round.
 */
export type RaisedIn = 'after-last-round' | 'last-fix-review' | 'round';

/** A Minor on the pull request's own lines that this rubric governs. */
export const isAuthoredMinor = (
  finding: Finding,
  isAuthored: (finding: Finding) => boolean
): boolean =>
  !finding.isSecurity && !isCriticalOrMajor(finding) && isAuthored(finding);

/**
 * `isAuthored`, less the findings a person accepted: an accepted one stays
 * settled, never fixed, judged or deferred again.
 */
export const unacceptedAuthored =
  (
    context: Pick<FlowContext, 'state'>,
    isAuthored: (finding: Finding) => boolean
  ): ((finding: Finding) => boolean) =>
  (finding) =>
    !isAcceptedFinding(context.state.everyAccept ?? [], finding) &&
    isAuthored(finding);

/** An authored Minor the full loop still settles; never one in any other flow. */
export const isLoopAuthoredMinor = (
  context: Pick<FlowContext, 'loop'>,
  finding: Finding
): boolean =>
  context.loop !== undefined &&
  isAuthoredMinor(finding, context.loop.isUnacceptedAuthored);

const driverCriterion = (
  finding: Finding,
  raisedIn: RaisedIn
): DeferralCriterion | undefined => {
  if (finding.outcome === 'protected' || finding.outcome === 'scope-exceeded') {
    return 3;
  }

  if (raisedIn === 'last-fix-review') return 5;

  if (raisedIn === 'after-last-round') return 4;

  return undefined;
};

/** The driver's deferral of an authored Minor, or undefined when the run fixes it. */
export const driverDeferral = (
  finding: Finding,
  raisedIn: RaisedIn
): Deferral | undefined => {
  const criterion = driverCriterion(finding, raisedIn);

  return criterion === undefined ? undefined : (
      {by: 'driver', criterion, reason: deferralCriterionText[criterion]}
    );
};

/** The open authored Minors among `findings` in the full loop; none in any other flow. */
export const authoredOpenMinors = (
  context: Pick<FlowContext, 'loop'>,
  findings: readonly Finding[]
): Finding[] =>
  findings.filter(
    (finding) =>
      finding.outcome === 'open' && isLoopAuthoredMinor(context, finding)
  );

/** Marks `finding` deferred under `deferral`. */
export const deferFinding = (
  context: Pick<FlowContext, 'auditFolder' | 'effects'>,
  finding: Finding,
  deferral: Deferral
): void => {
  finding.outcome = 'deferred';
  finding.deferral = deferral;
  finding.notes.push(
    `deferred (criterion ${deferral.criterion}, by the ${deferral.by}): ${deferral.reason}`
  );
  logEvent(context, {
    by: deferral.by,
    criterion: deferral.criterion,
    finding: finding.id,
    kind: 'deferred',
  });
};

/** Defers each of `findings` the driver's own criteria cover at `raisedIn`. */
export const deferByDriver = (
  context: Pick<FlowContext, 'auditFolder' | 'effects'>,
  findings: readonly Finding[],
  raisedIn: RaisedIn
): void => {
  for (const finding of findings) {
    const deferral = driverDeferral(finding, raisedIn);

    if (deferral !== undefined) deferFinding(context, finding, deferral);
  }
};

/**
 * The authored, non-security findings a settle would leave standing as
 * accepted residuals. In the full loop each one is a fault: it should have
 * been fixed, deferred or parked.
 */
export const authoredLeftStanding = (
  findings: readonly Finding[],
  isAuthored: (finding: Finding) => boolean
): Finding[] =>
  findings.filter(
    (finding) =>
      !finding.isSecurity &&
      (finding.outcome === 'open' || LEFT_STANDING.includes(finding.outcome)) &&
      isAuthored(finding)
  );

/** The authored Minors among `findings` a settle would leave standing as accepted residuals. */
export const authoredStandingMinors = (
  findings: readonly Finding[],
  isAuthored: (finding: Finding) => boolean
): Finding[] =>
  authoredLeftStanding(findings, isAuthored).filter(
    (finding) => !isCriticalOrMajor(finding)
  );

/** Parks when an authored finding would settle as an accepted residual. */
export const parkOnAuthoredLeftStanding = (
  findings: readonly Finding[],
  isAuthored: (finding: Finding) => boolean
): void => {
  const standing = authoredLeftStanding(findings, isAuthored);
  const [first] = standing;

  if (first === undefined) return;

  throw new AuditStop(
    'parked',
    `a finding on the pull request's own lines was neither fixed nor deferred: ${publicName(first)}`,
    standing
  );
};
