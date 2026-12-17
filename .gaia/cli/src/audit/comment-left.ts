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
import {acceptKey, isAcceptedFinding} from './accept.js';
import type {Acceptance} from './accept.js';
import {descriptionFindings, unfixedOutcomes} from './comment-attention.js';
import {deferredSection} from './comment-deferred.js';
import {rowLocation} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import {isTriagedTag, REASON_TAGS} from './reason-tags.js';
import {carriedFindings} from './record-tier-fields.js';
import type {RecordFinding} from './record.js';
import {isStandingSecurity} from './security-record.js';
import {severities} from './state.js';

const LEFT_HEADING = 'Left in the code after merge:';

const NOTHING_LEFT = 'Nothing is left in the code after merge.';

export const RESIDUE_NEXT_STEP =
  'Run /gaia-residue after merging to decide on these.';

const acceptedRow = ({finding, impact}: Acceptance): LeftRow => ({
  ...(impact === undefined ? {} : {impact}),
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
// still gets its row on a clean run: the challenger reads the accept as a
// ruling, so a refutation may rest on the person's decision. A run that
// parks lists a refuted or unfixed one in its own section, so the accept adds
// no second row; one that parks before raising it keeps the accept's own row.
const isShownOrGone = (summary: AuditSummary, accept: Acceptance): boolean =>
  summary.findings.some(
    (finding) =>
      isAcceptedFinding([accept], finding) &&
      (finding.isSecurity ||
        finding.outcome === 'fixed' ||
        finding.outcome === 'disputed' ||
        (summary.verdict !== 'clean' &&
          (finding.outcome === 'refuted' ||
            unfixedOutcomes.has(finding.outcome))) ||
        summary.leftovers.some(
          (entry) =>
            entry.tag === REASON_TAGS.kept &&
            entry.path === (finding.file || '-') &&
            entry.line === (finding.line ?? 0) &&
            entry.summary === finding.summary
        ))
  );

// Whether this run fixed the accepted defect, at any severity: same file and
// summary (and id, for a fileless finding). The echoed key alone does not
// count, since a review can echo a key on another defect.
const isFixed = (summary: AuditSummary, accept: Acceptance): boolean =>
  summary.findings.some(
    (finding) =>
      finding.outcome === 'fixed' &&
      finding.file === accept.finding.file &&
      finding.summary === accept.finding.summary &&
      (finding.file !== '' || finding.id === accept.finding.id)
  );

const severityRank = (accept: Acceptance): number =>
  severities.indexOf(accept.finding.severity);

// The defect each accept stands for. Accepts on one file with one summary
// merge across heads when every head holding one holds them at a single line,
// so a defect accepted again after its line moved shows once; otherwise the
// line keeps them apart, since pairing them would guess, and a guess can drop
// a kept defect while a moved one listed twice drops nothing.
const defectKeys = (accepts: readonly Acceptance[]): string[] => {
  const linesByHead = new Map<string, Map<string, Set<number>>>();

  for (const {finding, head} of accepts) {
    const group = `${finding.file}\n${finding.summary}`;
    const heads = linesByHead.get(group) ?? new Map<string, Set<number>>();
    const lines = heads.get(head ?? '') ?? new Set<number>();

    lines.add(finding.line ?? 0);
    heads.set(head ?? '', lines);
    linesByHead.set(group, heads);
  }

  return accepts.map(({finding}) => {
    const group = `${finding.file}\n${finding.summary}`;
    const heads = [...(linesByHead.get(group)?.values() ?? [])];

    return heads.every((lines) => lines.size === 1) ? group : (
        `${group}\n${finding.line ?? 0}`
      );
  });
};

// The accepts that may still stand in the code: every head's that settles
// (`settlingAccepts`), less one whose defect this run fixed. A defect accepted
// on more than one head keeps its most severe accept, so it shows once.
// A summary that carries neither set has only this head's `accepted`.
const standingAccepts = (summary: AuditSummary): Acceptance[] => {
  const standing = (
    summary.everyAccept === undefined && summary.headAccepts === undefined ?
      summary.accepted
    : settlingAccepts(summary)).filter((accept) => !isFixed(summary, accept));
  const keys = defectKeys(standing);
  const byDefect = new Map<string, Acceptance>();

  for (const [index, accept] of standing.entries()) {
    const defect = keys[index] ?? '';
    const kept = byDefect.get(defect);

    if (kept === undefined || severityRank(accept) < severityRank(kept)) {
      byDefect.set(defect, accept);
    }
  }

  return [...byDefect.values()];
};

// A clean run lists its description findings in their own section, so an
// accept on one listed there adds no kept row.
const isListedDescription = (
  summary: AuditSummary,
  accept: Acceptance
): boolean =>
  summary.verdict === 'clean' &&
  descriptionFindings(summary, carriedFindings(summary)).some(
    // The same defect at any severity, or one this run settled under the
    // accept's echoed key, which `Settled by an earlier accept` pairs with the
    // accepted summary. Any other key match keeps the kept row, so a key
    // echoed on the wrong defect is still seen.
    (finding) =>
      finding.file === accept.finding.file &&
      (finding.summary === accept.finding.summary ||
        ('echoedAccept' in finding &&
          finding.echoedAccept !== undefined &&
          finding.id === acceptKey(accept)))
  );

const keptRows = (summary: AuditSummary): LeftRow[] => [
  ...summary.leftovers
    .filter((entry) => !isTriagedTag(entry.tag))
    .map(leftoverRow),
  ...standingAccepts(summary)
    .filter(
      (accept) =>
        !accept.finding.isSecurity &&
        !isShownOrGone(summary, accept) &&
        !isListedDescription(summary, accept)
    )
    .map(acceptedRow),
];

/** The kept line for accepted security findings, whose detail stays local. */
export const keptSecurityLines = (summary: AuditSummary): string[] => {
  const count = standingAccepts(summary).filter(
    ({finding}) => finding.isSecurity
  ).length;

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
  // A deferred finding a person accepted is kept, so it gets the accept's row
  // and no debt key.
  const deferred = deferredSection(summary.findings, carried, (finding) =>
    isAcceptedFinding(standingAccepts(summary), finding)
  );
  const hasTriageRow =
    deferred.length > 0 ||
    summary.leftovers.some((entry) => isTriagedTag(entry.tag));
  const hasRows = kept.length > 0 || hasTriageRow;
  // A security finding still in the code is listed only as a count, outside
  // this list, but the list may not then say nothing is left.
  const hasSecurityLeft =
    keptSecurityLines(summary).length > 0 ||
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
