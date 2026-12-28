/**
 * What a person's accept settles before a fix: the findings it names leave
 * `open` with no fix attempt.
 */
import {matchingAccept} from './accept.js';
import type {Acceptance} from './accept.js';
import type {Finding} from './state.js';
import {isCriticalOrMajor} from './state.js';

/** A pull request's accepts on every head, and on the audited head alone. */
export type RecordedAccepts = {
  everyAccept?: readonly Acceptance[];
  headAccepts?: readonly Acceptance[];
};

/**
 * The accepts that may settle a finding: any head's, except a requirement
 * conflict's, which counts only on the head it was recorded on.
 */
export const settlingAccepts = ({
  everyAccept = [],
  headAccepts = [],
}: RecordedAccepts): Acceptance[] => [
  ...everyAccept.filter(({finding}) => finding.isConflict !== true),
  ...headAccepts.filter(({finding}) => finding.isConflict === true),
];

/** Every accept a run read or ended on, any head's, one that settles nothing here included. */
export const recordedAccepts = ({
  accepted,
  everyAccept = [],
  headAccepts = [],
  withheldAccepts = [],
}: RecordedAccepts & {
  accepted: readonly Acceptance[];
  withheldAccepts?: readonly Acceptance[];
}): Acceptance[] => [
  ...accepted,
  ...everyAccept,
  ...headAccepts,
  ...withheldAccepts,
];

// Gives each open Critical or Major in `findings` that one of `accepts` settles
// the outcome and note given.
const settleAccepted = (
  accepts: readonly Acceptance[],
  findings: readonly Finding[],
  {note, outcome}: {note: string; outcome: Finding['outcome']}
): void => {
  for (const finding of findings) {
    const accept =
      finding.outcome === 'open' && isCriticalOrMajor(finding) ?
        matchingAccept(accepts, finding)
      : undefined;

    if (accept !== undefined) {
      finding.outcome = outcome;
      finding.notes.push(note);

      // Only the echoed key, or a prose finding's quoted text, matched: a key
      // echoed on the wrong defect would settle a Major nobody accepted, so the audit summary shows both findings' texts.
      if (accept.finding.summary !== finding.summary) {
        finding.echoedAccept = accept.finding.summary;
      }
    }
  }
};

/**
 * Settles each open Critical or Major in `findings` that a person already
 * accepted as past its scope budget, so no fix retries it and parks again.
 */
export const settleAcceptedOverBudget = (
  accepts: readonly Acceptance[],
  findings: readonly Finding[]
): void => {
  settleAccepted(
    accepts.filter(({finding}) => finding.isScopeExceeded === true),
    findings,
    {
      note: 'a person accepted this as by design: not retried',
      outcome: 'scope-exceeded',
    }
  );
};

/**
 * Settles each open Critical or Major in `findings` that a person accepted as
 * a requirement conflict, given this head's accepts only, before any fix: the
 * rerun's challenger may not report the conflict again, and the default route
 * fixes before it challenges.
 */
export const settleAcceptedConflicts = (
  accepts: readonly Acceptance[],
  findings: readonly Finding[]
): void => {
  settleAccepted(
    accepts.filter(({finding}) => finding.isConflict === true),
    findings,
    {
      note: 'a person accepted this requirement conflict as by design: not fixed',
      outcome: 'recorded',
    }
  );
};

/**
 * Settles each open Critical or Major in `findings` a person accepted for any
 * reason, for a fix that runs with no challenger to read the ruling.
 */
export const settleAcceptedByDesign = (
  accepts: readonly Acceptance[],
  findings: readonly Finding[]
): void => {
  settleAccepted(accepts, findings, {
    note: 'a person accepted this as by design: not fixed',
    outcome: 'recorded',
  });
};
