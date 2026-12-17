/**
 * The rule for a Minor on lines the pull request wrote. Every flow fixes it in
 * the run. One left unfixed is recorded, except in the full loop, which defers
 * it under a named criterion and never leaves it as an accepted residual: the
 * driver decides the criteria it can read from the run (3, 4, 5); the judge
 * decides 1 and 2.
 */
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {publicName} from './challenge.js';
import {AuditStop} from './model.js';
import {LEFT_STANDING} from './review-scope.js';
import {isCoveredBy, isFlagged, runSecuritySet} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {
  isAbandonedFixNote,
  isCriticalOrMajor,
  logEvent,
  PROSE_SOURCE,
} from './state.js';

/** Why a deferred Minor was not fixed in the run, and who decided. */
export type Deferral = {
  by: 'driver' | 'judge';
  criterion: DeferralCriterion;
  reason: string;
};

export const deferralCriterionText = {
  1: 'a rare edge case, or it needs an unusual environment',
  2: 'the fix needs a design decision the issue did not make',
  3: "the fix reaches past its scope budget, or into a path the run may not edit: protected in an unattended run, on the fix verifier's enforcement list, or outside the repository",
  4: 'raised after the run had no fix round left, so fixing it would cost another audit run',
  5: "raised by the last fix review on an earlier finding's fix, with no fix review left to check its own",
} as const;

export type DeferralCriterion = keyof typeof deferralCriterionText;

/**
 * Where in the loop a finding was raised: in a round whose fix is still to
 * come, by the last fix review the bound allows, or after the last fix round.
 */
export type RaisedIn = 'after-last-round' | 'last-fix-review' | 'round';

/**
 * The note on a loop's authored Minor whose own file no fixer may edit (on the
 * fix verifier's enforcement list, or outside the repository): settled as a
 * fixer decline, but past the pull request's reach, so the driver defers it.
 */
export const PAST_REACH_NOTE =
  "past the pull request's reach: no fixer may edit its file";

type MinorContext = Pick<
  FlowContext,
  'isUnacceptedAuthored' | 'loop' | 'state'
>;

/**
 * `isAuthored`, less the findings a person's accept settles at this head
 * (`settlingAccepts`), which are never fixed, judged or deferred again.
 */
export const unacceptedAuthored =
  (
    context: Pick<FlowContext, 'state'>,
    isAuthored: (finding: Finding) => boolean
  ): ((finding: Finding) => boolean) =>
  (finding) =>
    !isAcceptedFinding(settlingAccepts(context.state), finding) &&
    isAuthored(finding);

// A Minor on the pull request's own lines that this rubric governs.
const isTakenMinor = (
  isAuthored: FlowContext['isUnacceptedAuthored'],
  finding: Finding
): boolean =>
  isAuthored !== undefined &&
  finding.source !== PROSE_SOURCE &&
  !finding.isSecurity &&
  !isCriticalOrMajor(finding) &&
  isAuthored(finding);

// Whether `finding` is security only because a test its own abandoned fix
// discarded shares its file.
const isSecurityByOwnTest = (
  {state}: Pick<FlowContext, 'state'>,
  finding: Finding
): boolean =>
  finding.isSecurity &&
  !isFlagged(finding) &&
  !isCoveredBy(
    runSecuritySet(
      state.findings.filter(
        ({discardedTestTargets}) =>
          discardedTestTargets?.includes(finding.id) !== true
      )
    ),
    finding
  );

/**
 * An authored Minor a fix takes; never one a person accepted, a security
 * finding, nor a prose-check finding, whose check bounds its own fixes. Outside
 * the full loop, one that is security only by its own discarded test still
 * counts, since only its retry can prove that test's hole closed.
 */
export const isFixableMinor = (
  context: MinorContext,
  finding: Finding
): boolean =>
  context.loop === undefined ?
    isTakenMinor(
      context.isUnacceptedAuthored,
      isSecurityByOwnTest(context, finding) ?
        {...finding, isSecurity: false}
      : finding
    )
  : isTakenMinor(context.loop.isUnacceptedAuthored, finding);

/**
 * Whether a fix of `findings` holds only authored Minors outside the full
 * loop: one that cannot land is taken back and recorded where another would
 * park, except a failed push that cannot be undone (`pushFix`). Read once, as
 * the fix opens (`FixSession.isMinorsOnly`): a test the fix writes can mark its
 * own Minor as security.
 */
export const isMinorsOnly = (
  context: MinorContext,
  findings: readonly Finding[]
): boolean =>
  context.loop === undefined &&
  findings.every((finding) => isFixableMinor(context, finding));

/**
 * Whether the next fix reads what an earlier fixer noted on `finding`: any
 * finding in the full loop, and only a Minor a fix takes in any other flow.
 */
export const readsEarlierNotes = (
  context: MinorContext,
  finding: Finding
): boolean => context.loop !== undefined || isFixableMinor(context, finding);

/** An authored Minor the full loop settles; never one in any other flow. */
export const isLoopAuthoredMinor = (
  {loop}: Pick<FlowContext, 'loop'>,
  finding: Finding
): boolean => isTakenMinor(loop?.isUnacceptedAuthored, finding);

const driverCriterion = (
  finding: Finding,
  raisedIn: RaisedIn
): DeferralCriterion | undefined => {
  if (
    finding.outcome === 'protected' ||
    finding.outcome === 'scope-exceeded' ||
    finding.notes.includes(PAST_REACH_NOTE)
  ) {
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

/**
 * The open authored Minors among `findings`, which the next fix takes. Outside
 * the full loop, one whose fix this run already abandoned is left out, since it
 * would cost the others their fix again, unless that fix discarded a failing
 * security test: only a later fix of the same Minor can prove the hole closed.
 * One raised again as a Critical or Major (`raisedAgain`) is left to that
 * raise's fix, unless the raise is refuted.
 */
export const authoredOpenMinors = (
  context: MinorContext,
  findings: readonly Finding[]
): Finding[] => {
  const unproven = new Set(
    context.state.findings.flatMap(
      ({discardedTestTargets}) => discardedTestTargets ?? []
    )
  );

  return findings.filter(
    (finding) =>
      finding.outcome === 'open' &&
      isFixableMinor(context, finding) &&
      (finding.raisedAgain === undefined ||
        finding.raisedAgain.refutation !== undefined) &&
      (context.loop !== undefined ||
        unproven.has(finding.id) ||
        !finding.notes.some(isAbandonedFixNote))
  );
};

/** The note a deferred finding carries, which the judge reads. */
export const deferralNote = (deferral: Deferral): string =>
  `deferred (criterion ${deferral.criterion}, by the ${deferral.by}): ${deferral.reason}`;

/** Marks `finding` deferred under `deferral`. */
export const deferFinding = (
  context: Pick<FlowContext, 'auditFolder' | 'effects'>,
  finding: Finding,
  deferral: Deferral
): void => {
  finding.outcome = 'deferred';
  finding.deferral = deferral;
  finding.notes.push(deferralNote(deferral));
  logEvent(context, {
    by: deferral.by,
    criterion: deferral.criterion,
    finding: finding.id,
    kind: 'deferred',
  });
};

/**
 * Defers each of `findings` the driver's own criteria cover at `raisedIn`, in
 * the full loop; any other flow leaves them for its final settle to record.
 */
export const deferByDriver = (
  context: Pick<FlowContext, 'auditFolder' | 'effects' | 'loop'>,
  findings: readonly Finding[],
  raisedIn: RaisedIn
): void => {
  if (context.loop === undefined) return;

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
const authoredLeftStanding = (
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

const parkOnStanding = (standing: readonly Finding[]): void => {
  const [first] = standing;

  if (first === undefined) return;

  throw new AuditStop(
    'parked',
    `a finding on the pull request's own lines was neither fixed nor deferred: ${publicName(first)}`,
    standing
  );
};

/** Parks when an authored finding would settle as an accepted residual. */
export const parkOnAuthoredLeftStanding = (
  findings: readonly Finding[],
  isAuthored: (finding: Finding) => boolean
): void => {
  parkOnStanding(authoredLeftStanding(findings, isAuthored));
};

/** Parks when an authored Minor would settle as an accepted residual. */
export const parkOnAuthoredStandingMinors = (
  findings: readonly Finding[],
  isAuthored: (finding: Finding) => boolean
): void => {
  parkOnStanding(authoredStandingMinors(findings, isAuthored));
};
