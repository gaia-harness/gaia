/**
 * The findings a fix round takes although the pull request did not write their
 * lines, because each breaks a requirement the pull request states.
 */
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {askBrief, briefVerdict} from './brief-dispute.js';
import {settleEach} from './challenge.js';
import {isHarmless, recordHarmlessBreak} from './fix-breaks.js';
import {repliedFixFiles, setFixFiles} from './fix-files.js';
import {unchangedSiblings} from './fix-siblings.js';
import {isFixableMinor, isSecurityHeld} from './minor-rubric.js';
import type {Finding, FlowContext} from './state.js';
import {
  isCriticalOrMajor,
  logEvent,
  PR_BODY_FILE,
  PROSE_SOURCE,
} from './state.js';
import {snapshotTree} from './tree-check.js';

// Whether only the exception for a broken requirement gets `finding` a fix, or
// (`isOwnFixReview`) no check has read a claim its row or its repair rests on.
const needsAdmission = (
  context: FlowContext,
  finding: Finding,
  {
    isOwnFixReview,
    siblings,
  }: {isOwnFixReview: boolean; siblings: readonly Finding[]}
): boolean =>
  finding.outcome === 'open' &&
  finding.requirement !== undefined &&
  finding.admittedAs === undefined &&
  finding.file !== PR_BODY_FILE &&
  finding.source !== PROSE_SOURCE &&
  !isAcceptedFinding(settlingAccepts(context.state), finding) &&
  !isSecurityHeld(context, finding) &&
  (siblings.includes(finding) ||
    isOwnFixReview ||
    (!isCriticalOrMajor(finding) && !isFixableMinor(context, finding)));

const admitOne = async (
  context: FlowContext,
  finding: Finding,
  treeBefore: string
): Promise<void> => {
  const reply = await askBrief(context, finding, {
    label: 'Requirement check',
    treeBefore,
    why: `the review says it breaks requirement ${finding.requirement?.id ?? ''}, "${finding.requirement?.text ?? ''}". A real requirement can be named for an unrelated defect, so answer BRIEF-REQUIRES only when that requirement itself demands this repair.`,
  });
  const isAdmitted =
    reply !== undefined && briefVerdict(reply)?.keyword === 'BRIEF-REQUIRES';

  finding.isRequirementUnchecked = false;

  if (isAdmitted) {
    // A break stays one.
    if (finding.admittedAs !== 'fix-break') finding.admittedAs = 'requirement';

    const files = repliedFixFiles(reply);

    if (files !== undefined) setFixFiles(finding, files);
  } else {
    delete finding.requirement;
    finding.isRequirementRejected = true;

    // Only a break an earlier run left, or one that gained its claim since, is
    // asked here already marked `fix-break`.
    if (finding.admittedAs === 'fix-break' && isHarmless(finding)) {
      // Nobody read the brief when the call failed, so `isRareAndHarmless` comes
      // off and neither this check nor the caller's settling records the break.
      if (reply === undefined) delete finding.isRareAndHarmless;
      else recordHarmlessBreak(finding);
    }
  }

  logEvent(context, {
    finding: finding.id,
    isAdmitted,
    kind: 'requirement-check',
  });
};

// The breaks whose claim no check has answered: one an earlier run left, unless
// its record calls the claim admitted (`carriedRequirement` reads that as
// checked), and one a re-report gave a claim since (`claimRequirement`).
const uncheckedBreaks = (context: FlowContext): Finding[] => {
  const {carriedBreaks = [], findings} = context.state;

  return findings.filter(
    (finding) =>
      finding.admittedAs === 'fix-break' &&
      finding.outcome === 'open' &&
      finding.requirement !== undefined &&
      (finding.isRequirementUnchecked === true ||
        (finding.isRequirementUnchecked === undefined &&
          carriedBreaks.some(({id}) => id === finding.id))) &&
      !isCriticalOrMajor(finding) &&
      !isSecurityHeld(context, finding)
  );
};

/**
 * Called before a review, returns what lists the earlier Minors its re-reports
 * gave a claim, including one the review does not return as a finding.
 */
export const trackGainedClaims = ({
  state,
}: Pick<FlowContext, 'state'>): (() => Finding[]) => {
  const unclaimed = state.findings.filter(
    ({requirement}) => requirement === undefined
  );

  return () =>
    unclaimed.filter(
      (finding) =>
        finding.requirement !== undefined && !isCriticalOrMajor(finding)
    );
};

/**
 * Admits to the fix each open finding whose stated requirement a second reading
 * of the brief agrees it breaks. Any other answer, and a call that failed,
 * takes the claim back. A rare and harmless finding already marked `fix-break`
 * is then recorded when the check answered, and loses its harmless mark when the
 * call failed, so a fix takes it. A call that stops the run leaves the claim
 * marked unchecked.
 * With `isOwnFixReview`, `findings` are ones a review of the audit's own fix
 * answered about, and each unchecked claim is checked, also on a finding a fix
 * takes anyway.
 */
export const admitRequirementBreaks = async (
  context: FlowContext,
  findings: readonly Finding[],
  {isOwnFixReview = false}: {isOwnFixReview?: boolean} = {}
): Promise<void> => {
  const claiming = findings.filter(
    ({requirement}) => requirement !== undefined
  );

  const siblings =
    claiming.length === 0 ? [] : unchangedSiblings(context, claiming);
  const asked = [
    ...new Set([
      ...claiming.filter((finding) =>
        needsAdmission(context, finding, {isOwnFixReview, siblings})
      ),
      ...uncheckedBreaks(context),
    ]),
  ];

  if (asked.length === 0) return;

  for (const finding of asked) finding.isRequirementUnchecked = true;

  const treeBefore = snapshotTree(context.effects, context.root);
  const [failure] = await settleEach(asked, async (finding) =>
    admitOne(context, finding, treeBefore)
  );

  if (failure !== undefined) throw failure;
};
