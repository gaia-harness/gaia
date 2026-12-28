/**
 * The rule for a Minor on lines the pull request wrote, or admitted to a fix
 * from elsewhere (`Finding.admittedAs`). Every flow fixes it in the run, except
 * one the security handling holds (`isSecurityHeld`), which is outside this
 * rule. One left unfixed is recorded, or deferred under a named criterion in
 * the full loop: the driver decides the criteria it can read from the run (3,
 * 4, 5); the judge decides 1 and 2. The comment lists a deferred one, or only
 * counts it when it is marked security; the local security record then holds it.
 */
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {AuditStop} from './audit-stop.js';
import {publicName} from './challenge.js';
import {isAbandonedFixNote} from './finding-notes.js';
import {LEFT_STANDING} from './review-scope.js';
import {isHeldAsSecurity} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {
  isCriticalOrMajor,
  logEvent,
  PROSE_SOURCE,
  TEST_VALUE_SOURCE,
} from './state.js';

/** Why a deferred Minor was not fixed in the run, and who decided. */
export type Deferral = {
  by: 'driver' | 'judge';
  criterion: DeferralCriterion;
  reason: string;
  /** Set on a criterion 3 deferral whose fix needs a file the audit may not edit, not one past its scope budget. */
  unreachable?: true;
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
 * The note on a loop's authored Minor that needs a file no fixer may edit (its
 * own, or one its judge's direction names on the fix verifier's enforcement
 * list): its fix did not land, and no later one can, so the driver defers it.
 */
export const PAST_REACH_NOTE =
  "past the pull request's reach: no fixer may edit a file it needs";

type MinorContext = Pick<
  FlowContext,
  'isUnacceptedAuthored' | 'loop' | 'state'
>;

/**
 * `isAuthored`, with the findings admitted to a fix from elsewhere
 * (`Finding.admittedAs`) and less the findings a person's accept settles at this head
 * (`settlingAccepts`), which are never fixed, judged or deferred again.
 */
export const unacceptedAuthored =
  (
    context: Pick<FlowContext, 'state'>,
    isAuthored: (finding: Finding) => boolean
  ): ((finding: Finding) => boolean) =>
  (finding) =>
    !isAcceptedFinding(settlingAccepts(context.state), finding) &&
    (finding.admittedAs !== undefined || isAuthored(finding));

// A Minor this rubric governs.
const isTakenMinor = (
  isAuthored: FlowContext['isUnacceptedAuthored'],
  finding: Finding
): boolean =>
  isAuthored !== undefined &&
  finding.source !== PROSE_SOURCE &&
  !finding.isSecurity &&
  !isCriticalOrMajor(finding) &&
  isAuthored(finding);

/**
 * Whether the security handling holds `finding` back from an ordinary fix
 * (`isHeldAsSecurity`). One that only states a security finding's problem in
 * another file is still fixed. Outside the full loop, so is one whose file is covered only by a
 * test its own abandoned fix discarded. `target` is the finding that fix was
 * for, when `finding` raises it again.
 */
export const isSecurityHeld = (
  {loop, state}: Pick<FlowContext, 'loop' | 'state'>,
  finding: Finding,
  target: Finding = finding
): boolean =>
  isHeldAsSecurity(
    state.findings.filter(
      ({discardedTestTargets}) =>
        loop !== undefined || discardedTestTargets?.includes(target.id) !== true
    ),
    finding
  );

/**
 * An authored Minor a fix takes; never one a person accepted, one the security
 * handling holds (`isSecurityHeld`), nor a prose-check finding, whose check
 * bounds its own fixes.
 */
export const isFixableMinor = (
  context: MinorContext,
  finding: Finding
): boolean =>
  isTakenMinor((context.loop ?? context).isUnacceptedAuthored, {
    ...finding,
    isSecurity: isSecurityHeld(context, finding),
  });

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
  context: Pick<FlowContext, 'loop' | 'state'>,
  finding: Finding
): boolean => context.loop !== undefined && isFixableMinor(context, finding);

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

  if (criterion === undefined) return undefined;

  const isUnreachable = criterion === 3 && finding.outcome !== 'scope-exceeded';

  return {
    by: 'driver',
    criterion,
    reason: deferralCriterionText[criterion],
    ...(isUnreachable ? {unreachable: true} : {}),
  };
};

/**
 * The open authored Minors among `findings`, which the next fix takes. Outside
 * the full loop, one whose fix this run already abandoned is left out, since it
 * would cost the others their fix again, unless that fix discarded a failing
 * security test: only a later fix of the same Minor can prove the hole closed.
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
      (context.loop !== undefined ||
        unproven.has(finding.id) ||
        !finding.notes.some(isAbandonedFixNote))
  );
};

/**
 * The open authored Minors among `findings` with an abandoned fix that another
 * finding shared. One since tried on its own is still returned: the caller
 * leaves it out.
 */
export const sharedAbandonMinors = (
  context: MinorContext,
  findings: readonly Finding[]
): Finding[] =>
  findings.filter(
    (finding) =>
      finding.outcome === 'open' &&
      isFixableMinor(context, finding) &&
      finding.notes.some(
        (note) =>
          isAbandonedFixNote(note) &&
          context.state.findings.some(
            (other) => other !== finding && other.notes.includes(note)
          )
      )
  );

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

type StandingContext = Pick<FlowContext, 'loop' | 'state'>;

/**
 * The authored findings a settle would leave standing as residuals, less those
 * the security handling holds (`isSecurityHeld`) and the weak tests, which a
 * recorded row tracks. In the full loop each one is a
 * fault: it should have been fixed, deferred or parked.
 */
const authoredLeftStanding = (
  context: StandingContext,
  isAuthored: (finding: Finding) => boolean
): Finding[] =>
  context.state.findings.filter(
    (finding) =>
      finding.source !== TEST_VALUE_SOURCE &&
      (finding.outcome === 'open' || LEFT_STANDING.includes(finding.outcome)) &&
      isAuthored(finding) &&
      !isSecurityHeld(context, finding)
  );

/** The run's authored Minors a settle would leave standing as residuals. */
export const authoredStandingMinors = (
  context: StandingContext,
  isAuthored: (finding: Finding) => boolean
): Finding[] =>
  authoredLeftStanding(context, isAuthored).filter(
    (finding) => !isCriticalOrMajor(finding)
  );

const parkOnStanding = (standing: readonly Finding[]): void => {
  const [first] = standing;

  if (first === undefined) return;

  throw new AuditStop(
    'parked',
    `a finding this run had to fix or defer was neither fixed nor deferred: ${publicName(first)}`,
    standing
  );
};

/** Parks when an authored finding would be left untracked. */
export const parkOnAuthoredLeftStanding = (
  context: StandingContext,
  isAuthored: (finding: Finding) => boolean
): void => {
  parkOnStanding(authoredLeftStanding(context, isAuthored));
};

/** Parks when an authored Minor would be left untracked. */
export const parkOnAuthoredStandingMinors = (
  context: StandingContext,
  isAuthored: (finding: Finding) => boolean
): void => {
  parkOnStanding(authoredStandingMinors(context, isAuthored));
};
