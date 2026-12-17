/**
 * The summary comment's closing list: every problem still in the code after
 * merge, one row each with its reason tag, then the one next step when any
 * row is the residue tally's to triage. The keyed rows sit in the deferred
 * and leftovers spans the residue tally reads; a row a person kept has no key
 * and sits outside both, so it never returns for triage.
 */
import type {LeftRow} from '../residue/leftovers.js';
import {
  leftoverRow,
  leftRowLines,
  renderLeftovers,
} from '../residue/leftovers.js';
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import type {Acceptance} from './accept.js';
import {deferredSection} from './comment-deferred.js';
import {rowLocation} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import {isTriagedTag, REASON_TAGS} from './reason-tags.js';
import type {RecordFinding} from './record.js';
import {isStandingSecurity} from './security-record.js';

const LEFT_HEADING = 'Left in the code after merge:';

const NOTHING_LEFT = 'Nothing is left in the code after merge.';

export const RESIDUE_NEXT_STEP =
  'Run /gaia-residue after merging to decide on these.';

const acceptedRow = ({finding}: Acceptance): LeftRow => ({
  location: rowLocation(finding),
  severity: finding.severity,
  summary: finding.summary,
  tag: REASON_TAGS.kept,
});

// A rerun that ends on a person's accepts reruns no stage, so its kept
// findings arrive only as accepts. A run that settles its leftovers lists an
// accepted finding it raised again as a kept leftover, maybe under a new
// summary, one it fixed or disputed is gone, and one it now holds as security
// shows only as a count; either way the accept adds no row. A refuted one
// still gets its row: the challenger reads the accept as a ruling, so a
// refutation may rest on the person's decision and the finding is still in
// the code. A run that parks before settling keeps the accept's own row.
const isShownOrGone = (summary: AuditSummary, accept: Acceptance): boolean =>
  summary.findings.some(
    (finding) =>
      isAcceptedFinding([accept], finding) &&
      (finding.isSecurity ||
        finding.outcome === 'fixed' ||
        finding.outcome === 'disputed' ||
        summary.leftovers.some(
          (entry) =>
            entry.tag === REASON_TAGS.kept &&
            entry.path === (finding.file || '-') &&
            entry.line === (finding.line ?? 0) &&
            entry.summary === finding.summary
        ))
  );

// A rerun that read accepts as rulings carries them in `everyAccept` and
// `headAccepts`, and a conflict accept from an earlier head settles nothing
// here; a run that ended on accepts carries only this head's `accepted`.
const settlingFor = (summary: AuditSummary): readonly Acceptance[] =>
  summary.everyAccept === undefined && summary.headAccepts === undefined ?
    summary.accepted
  : settlingAccepts(summary);

const keptRows = (summary: AuditSummary): LeftRow[] => [
  ...summary.leftovers
    .filter((entry) => !isTriagedTag(entry.tag))
    .map(leftoverRow),
  ...settlingFor(summary)
    .filter(
      (accept) => !accept.finding.isSecurity && !isShownOrGone(summary, accept)
    )
    .map(acceptedRow),
];

/** The kept line for accepted security findings, whose detail stays local. */
export const keptSecurityLines = (
  accepted: readonly Acceptance[]
): string[] => {
  const count = accepted.filter(({finding}) => finding.isSecurity).length;

  if (count === 0) return [];

  const noun =
    count === 1 ? 'a security finding' : `${count} security findings`;

  return [`Kept by decision: ${noun} (recorded locally, not shown).`];
};

/**
 * The whole list, spans last but for the next step: the residue tally reads
 * each span from its last marker, so no model-written text may follow one.
 * `carried` holds the earlier run's deferred findings a narrow run kept.
 */
export const leftSection = (
  summary: AuditSummary,
  carried: readonly RecordFinding[]
): string[] => {
  const kept = keptRows(summary).flatMap(leftRowLines);
  const deferred = deferredSection(summary.findings, carried);
  const hasTriageRow =
    deferred.length > 0 ||
    summary.leftovers.some((entry) => isTriagedTag(entry.tag));
  const hasRows = kept.length > 0 || hasTriageRow;
  // A security finding still in the code is listed only as a count, outside
  // this list, but the list may not then say nothing is left.
  const hasSecurityLeft =
    summary.accepted.some(({finding}) => finding.isSecurity) ||
    summary.findings.some(isStandingSecurity);

  return [
    ...(hasRows ? [LEFT_HEADING, '']
    : summary.verdict === 'clean' && !hasSecurityLeft ? [NOTHING_LEFT, '']
    : []),
    ...kept,
    ...deferred,
    renderLeftovers(summary.leftovers),
    ...(hasTriageRow ? ['', RESIDUE_NEXT_STEP] : []),
  ];
};
