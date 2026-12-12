/** How a park words itself when the PR head is not the audited head. */
import type {AuditSummary} from './comment.js';
import {cutToBytes, PARK_DETAIL_MAX_BYTES} from './park.js';

/** The notes a length-limited field adds after the run's own reason. */
export type MovedHead = {
  park: string;
  /** Empty for a run that was not parked: the mismatch is its whole reason. */
  runReason: string;
  /** Absent when the run was not parked or the status lands on the audited head. */
  status?: string;
};

// A park keeps its own reason ahead of the mismatch: a fix commit the PR head
// does not show yet (its push failed, say) moves the audited head off the PR's.
// A park whose status lands off the audited head lists no stopping finding,
// which the reason has to say since its own part can count them. An unread PR
// head leaves the status on the audited head, so they stay listed.
export const movedHead = (
  summary: AuditSummary,
  prHead: string,
  statusHead: string
): {moved: MovedHead; reason: string} => {
  const mismatch =
    prHead === '' ?
      'the PR head could not be read'
    : `the PR head ${prHead.slice(0, 9)} is not the audited head`;

  if (summary.verdict !== 'parked') {
    return {moved: {park: mismatch, runReason: ''}, reason: mismatch};
  }

  const isOffHead = statusHead !== summary.head;
  const hasUnlisted = isOffHead && summary.stoppingFindings.length > 0;
  const unlisted =
    hasUnlisted ?
      ', so no stopping finding is listed to accept: run the audit again once the PR head is the audited head'
    : '';
  const unlistedShort = hasUnlisted ? ', no finding listed to accept' : '';

  return {
    moved: {
      park: `${mismatch}${unlisted}`,
      runReason: summary.reason,
      status: isOffHead ? `not the audited head${unlistedShort}` : undefined,
    },
    reason: `${[summary.reason, mismatch].filter(Boolean).join('; ')}${unlisted}`,
  };
};

// The run's reason then the note. The notes are ASCII, so their length in
// characters is their length in bytes.
const reasonThenNote = (
  runReason: string,
  note: string,
  cut: (reason: string, taken: number) => string
): string => {
  const suffix = runReason === '' ? note : `; ${note}`;

  return `${cut(runReason, suffix.length)}${suffix}`;
};

/**
 * The park detail and status reason of a moved head, each with the run's reason
 * cut so the field's limit keeps the whole note. `moved.runReason` must already
 * be scrubbed, as a scrub after the cut could lengthen it past the limit.
 * `statusReason` is undefined when the published reason serves as it is.
 */
export const movedHeadFields = (
  moved: MovedHead,
  statusReasonLimit: number
): {parkReason: string; statusReason: string | undefined} => ({
  parkReason: reasonThenNote(moved.runReason, moved.park, (reason, taken) =>
    cutToBytes(reason, PARK_DETAIL_MAX_BYTES - taken)
  ),
  statusReason:
    moved.status === undefined ?
      undefined
    : reasonThenNote(moved.runReason, moved.status, (reason, taken) =>
        reason.slice(0, statusReasonLimit - taken)
      ),
});
