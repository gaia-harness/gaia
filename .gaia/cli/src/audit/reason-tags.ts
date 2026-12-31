/**
 * The reason tag each row of the summary's residuals list
 * carries: why the finding is still in the code after merge. One fixed set for
 * every flow; only a deferral an older driver recorded reaches the
 * design-decision and edge-case tags.
 */
import {
  isAbandonedFixNote,
  isFixerNote,
  thisRunNotes,
} from './finding-notes.js';
import type {DeferralCriterion} from './minor-rubric.js';
import type {Finding} from './state.js';

export const REASON_TAGS = {
  anotherRun: 'Would need another audit run',
  designDecision: 'Needs a design decision',
  edgeCase: 'Edge case',
  kept: 'Kept by decision',
  olderThanFix: "Older than the audit's fix",
  outOfScope: 'Out of scope: needs its own issue',
  rareAndHarmless: 'Rare and harmless',
  requirementDeclined: 'Breaks a stated requirement: the fixer declined it',
  requirementFailed: 'Breaks a stated requirement: its fix did not land',
  requirementLate:
    'Breaks a stated requirement: raised after the last fix round',
  requirementNotTried:
    'Breaks a stated requirement: the run stopped before its fix',
  requirementOutOfReach:
    'Breaks a stated requirement: the audit may not edit a file its fix needs',
  requirementTooLarge: 'Breaks a stated requirement: its fix was too large',
  unnoticed: 'No user would notice',
  writtenByFix: "Written by the audit's fix",
} as const;

export type ReasonTag = (typeof REASON_TAGS)[keyof typeof REASON_TAGS];

/**
 * Whether a row with `tag` returns for `/gaia-residue` triage: every row but
 * one a person kept, which carries no debt key and sits outside the spans the
 * residue tally reads. An untagged leftover is triaged.
 */
export const isTriagedTag = (tag: ReasonTag | undefined): boolean =>
  tag !== REASON_TAGS.kept;

/** The tag a deferred finding's criterion maps to. */
export const criterionTag = {
  1: REASON_TAGS.edgeCase,
  2: REASON_TAGS.designDecision,
  3: REASON_TAGS.outOfScope,
  4: REASON_TAGS.anotherRun,
  5: REASON_TAGS.anotherRun,
} as const satisfies Record<DeferralCriterion, ReasonTag>;

// How a fixer's note opens when it took back a fix that a check failed on.
const GATE_DECLINE = 'cannot_fix: gate:';

/** How the driver's own `cannot_fix` note ends on a file no fixer may edit. */
export const NO_FIXER_MAY_EDIT = 'which no fixer may edit';

const mayNotEdit = ({notes, outcome}: Pick<Finding, 'notes' | 'outcome'>) =>
  outcome === 'protected' ||
  notes.some((note) => note.endsWith(NO_FIXER_MAY_EDIT));

// A fix round, of this run or of the one it is carried from, took the finding's
// repair back, or the repair the fixer claimed is not in the commit.
const isFailedFixNote = (note: string): boolean =>
  isAbandonedFixNote(note) ||
  /^fix \d+:/.test(note) ||
  note.startsWith(GATE_DECLINE);

// The notes that say how a finding's last fix went: this run's answer stands
// over one carried from an earlier run.
const fixNotes = (finding: Pick<Finding, 'notes'>): readonly string[] => {
  const own = thisRunNotes(finding);

  return own.some((note) => isFailedFixNote(note) || isFixerNote(note)) ? own
    : finding.notes;
};

/** Whether a fix of `finding` was tried and did not land. */
export const hasFailedFix = (finding: Pick<Finding, 'notes'>): boolean =>
  fixNotes(finding).some(isFailedFixNote);

/** The tag of a finding left standing that breaks a stated requirement: why its fix did not land. */
export const brokenRequirementTag = (
  finding: Pick<Finding, 'notes' | 'outcome'>
): ReasonTag => {
  if (finding.outcome === 'scope-exceeded') {
    return REASON_TAGS.requirementTooLarge;
  }

  if (mayNotEdit(finding)) return REASON_TAGS.requirementOutOfReach;

  if (hasFailedFix(finding)) return REASON_TAGS.requirementFailed;

  if (finding.outcome === 'polish' || fixNotes(finding).some(isFixerNote)) {
    return REASON_TAGS.requirementDeclined;
  }

  // Still open with no note of a fix: the run stopped before one settled it. A
  // record drops an abandoned fix's note, so a carried one may have been tried.
  return finding.outcome === 'open' ?
      REASON_TAGS.requirementNotTried
    : REASON_TAGS.requirementLate;
};

/**
 * The tag of a finding the run left standing and nobody accepted. One a
 * review recorded keeps that review's reason. Else one whose
 * fix the run may not make (a protected path, past its scope budget, a file no
 * fixer may edit), or that sits outside the lines the pull request wrote, needs its own issue; any
 * other one only a further fix and audit run would settle. One that breaks a
 * stated requirement says so, with why it was not fixed, unless no check has
 * answered on that claim.
 */
export const leftStandingTag = <
  Standing extends Pick<
    Finding,
    | 'isRequirementUnchecked'
    | 'notes'
    | 'outcome'
    | 'recordedTag'
    | 'requirement'
  >,
>(
  finding: Standing,
  isAuthored: (finding: Standing) => boolean
): ReasonTag => {
  if (
    finding.requirement !== undefined &&
    finding.isRequirementUnchecked !== true
  ) {
    return brokenRequirementTag(finding);
  }

  if (finding.recordedTag !== undefined) return finding.recordedTag;

  return (
      finding.outcome === 'scope-exceeded' ||
        mayNotEdit(finding) ||
        !isAuthored(finding)
    ) ?
      REASON_TAGS.outOfScope
    : REASON_TAGS.anotherRun;
};
