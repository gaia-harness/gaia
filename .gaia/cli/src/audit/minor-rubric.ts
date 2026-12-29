/**
 * The rule for a Minor on lines the pull request wrote, or admitted to a fix
 * from elsewhere (`Finding.admittedAs`). Which one a fix takes: `isFixableMinor`.
 * One left unfixed is recorded.
 */
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {isAbandonedFixNote} from './finding-notes.js';
import {isHeldAsSecurity} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, PROSE_SOURCE} from './state.js';
import {isUnnoticed} from './unnoticed-minor.js';

/**
 * Why an older driver deferred a Minor its run did not fix, and who decided. No
 * audit defers one now; a record can still carry one.
 */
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

type MinorContext = Pick<FlowContext, 'isUnacceptedAuthored' | 'state'>;

/**
 * `isAuthored`, with the findings admitted to a fix from elsewhere
 * (`Finding.admittedAs`) and less the findings a person's accept settles at this
 * head (`settlingAccepts`), which are never fixed again.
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
  !isUnnoticed(finding) &&
  isAuthored(finding);

/**
 * Whether the security handling holds `finding` back from an ordinary fix
 * (`isHeldAsSecurity`). One that only states a security finding's problem in
 * another file is still fixed. So is one whose file is covered only by a test
 * its own abandoned fix discarded. `target` is the finding that fix was for,
 * when `finding` raises it again.
 */
export const isSecurityHeld = (
  {state}: Pick<FlowContext, 'state'>,
  finding: Finding,
  target: Finding = finding
): boolean =>
  isHeldAsSecurity(
    state.findings.filter(
      ({discardedTestTargets}) =>
        discardedTestTargets?.includes(target.id) !== true
    ),
    finding
  );

/**
 * An authored Minor a fix takes; never one a person accepted, one the security
 * handling holds (`isSecurityHeld`), one no user would notice (`isUnnoticed`),
 * nor a prose-check finding, whose check bounds its own fixes.
 */
export const isFixableMinor = (
  context: MinorContext,
  finding: Finding
): boolean =>
  isTakenMinor(context.isUnacceptedAuthored, {
    ...finding,
    isSecurity: isSecurityHeld(context, finding),
  });

/**
 * Whether a fix of `findings` holds only authored Minors: one that cannot land
 * is taken back and recorded where another would park, except a failed push that
 * cannot be undone (`pushFix`). Read once, as the fix opens
 * (`FixSession.isMinorsOnly`): a test the fix writes can mark its own Minor as
 * security.
 */
export const isMinorsOnly = (
  context: MinorContext,
  findings: readonly Finding[]
): boolean => findings.every((finding) => isFixableMinor(context, finding));

/**
 * The open authored Minors among `findings`, which the next fix takes, and those
 * the audit's own fix broke, which it takes whatever holds an ordinary one back. One
 * whose fix this run already abandoned is left out, since it would cost the
 * others their fix again, unless that fix discarded a failing security test:
 * only a later fix of the same Minor can prove the hole closed.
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
      !isCriticalOrMajor(finding) &&
      (finding.admittedAs === 'fix-break' ||
        isFixableMinor(context, finding)) &&
      (unproven.has(finding.id) || !finding.notes.some(isAbandonedFixNote))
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
