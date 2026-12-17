/**
 * The reason tag each row of the summary comment's left-in-the-code list ends
 * with: why the finding is still in the code after merge. One fixed set for
 * every flow; only the full loop's deferral criteria reach the design-decision
 * and edge-case tags.
 */
import type {DeferralCriterion} from './minor-rubric.js';
import type {Finding} from './state.js';

export const REASON_TAGS = {
  anotherRun: 'Would need another audit run',
  designDecision: 'Needs a design decision',
  edgeCase: 'Edge case',
  kept: 'Kept by decision',
  outOfScope: 'Out of scope: needs its own issue',
} as const;

export type ReasonTag = (typeof REASON_TAGS)[keyof typeof REASON_TAGS];

/**
 * Whether a row with `tag` returns for `/gaia-residue` triage: every row but
 * one a person kept, which carries no debt key and sits outside the spans the
 * residue tally reads. An untagged leftover is triaged.
 */
export const isTriagedTag = (tag: ReasonTag | undefined): boolean =>
  tag !== REASON_TAGS.kept;

/** The tag a loop-deferred finding's criterion maps to. */
export const criterionTag = {
  1: REASON_TAGS.edgeCase,
  2: REASON_TAGS.designDecision,
  3: REASON_TAGS.outOfScope,
  4: REASON_TAGS.anotherRun,
  5: REASON_TAGS.anotherRun,
} as const satisfies Record<DeferralCriterion, ReasonTag>;

/** How the driver's own `cannot_fix` note ends on a file no fixer may edit. */
export const NO_FIXER_MAY_EDIT = 'which no fixer may edit';

/**
 * The tag of a finding the run left standing and nobody accepted. One whose
 * fix the run may not make (a protected path, past its scope budget, a file no
 * fixer may edit), or that sits outside the lines the pull request wrote, needs its own issue; any
 * other one only a further fix and audit run would settle.
 */
export const leftStandingTag = <
  Standing extends Pick<Finding, 'notes' | 'outcome'>,
>(
  finding: Standing,
  isAuthored: (finding: Standing) => boolean
): ReasonTag =>
  (
    finding.outcome === 'protected' ||
    finding.outcome === 'scope-exceeded' ||
    finding.notes.some((note) => note.endsWith(NO_FIXER_MAY_EDIT)) ||
    !isAuthored(finding)
  ) ?
    REASON_TAGS.outOfScope
  : REASON_TAGS.anotherRun;
