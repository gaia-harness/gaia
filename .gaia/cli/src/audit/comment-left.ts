/**
 * The summary comment's closing list: every problem still in the code after
 * merge, one row each with its reason tag, then the one next step when any
 * row is the residue tally's to triage. The keyed rows sit in the deferred
 * and leftovers spans the residue tally reads; a row a person kept has no key
 * and sits outside both, so it never returns for triage.
 */
import {attributeBody} from '../residue/attribution.js';
import type {LeftRow} from '../residue/leftovers.js';
import {
  leftoverRow,
  leftRowLines,
  renderLeftovers,
  residueText,
  SUMMARY_MARKER,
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
import {comparableFile, runSecuritySet} from './run-security.js';
import {isStandingSecurity} from './security-record.js';
import type {Finding} from './state.js';
import {severities} from './state.js';

const LEFT_HEADING = 'Left in the code after merge:';

const NOTHING_LEFT = 'Nothing is left in the code after merge.';

export const RESIDUE_NEXT_STEP =
  'Run /gaia-residue after merging to decide on these.';

export const UNOFFERED_NEXT_STEP =
  '/gaia-residue cannot offer a row with no file or line number; decide on those here.';

const acceptedRow = ({finding, impact}: Acceptance): LeftRow => ({
  ...(impact === undefined ? {} : {impact}),
  location: rowLocation(finding),
  severity: finding.severity,
  summary: finding.summary,
  tag: REASON_TAGS.kept,
});

// The accepted defect at any severity: same file and summary (and id, for a
// fileless finding). The echoed key alone does not count, since a review can
// echo a key on another defect.
const isSameDefect = (
  {finding: accepted}: Acceptance,
  finding: Finding
): boolean =>
  finding.file === accepted.file &&
  finding.summary === accepted.summary &&
  (finding.file !== '' || finding.id === accepted.id);

// Whether `finding` can be the defect `accept` names. When another accept has
// the same file and summary at another line, only the line tells them apart.
const isOnItsLine = (
  accepts: readonly Acceptance[],
  {finding: accepted}: Acceptance,
  finding: Finding
): boolean =>
  finding.line === accepted.line ||
  !accepts.some(
    (other) =>
      other.finding.file === accepted.file &&
      other.finding.summary === accepted.summary &&
      other.finding.line !== accepted.line
  );

// A rerun that ends on a person's accepts reruns no stage, so its kept
// findings arrive only as accepts. A run that settles its leftovers lists an
// accepted finding it raised again as a kept leftover, maybe under a new
// summary, and one it fixed or disputed is gone; either way the accept adds no
// row (nor does one `isHeldAsSecurity` names). A refuted one
// still gets its row on a clean run: the challenger reads the accept as a
// ruling, so a refutation may rest on the person's decision. A run that
// parks lists a refuted or unfixed one in its own section, so the accept adds
// no second row; one that parks before raising it keeps the accept's own row.
const isShownOrGone = (
  summary: AuditSummary,
  accepts: readonly Acceptance[],
  accept: Acceptance
): boolean =>
  summary.findings.some(
    (finding) =>
      // The same defect raised past its accepted severity is this run's to list.
      (isAcceptedFinding([accept], finding) || isSameDefect(accept, finding)) &&
      isOnItsLine(accepts, accept, finding) &&
      (finding.outcome === 'fixed' ||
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

// Whether this run holds the accepted finding as security: in a file its
// security set covers, or raised again as a security finding under the same
// words or the accept's key, at any severity and in any file. The comment then
// shows none of the accept's text.
const isHeldAsSecurity = (
  summary: AuditSummary,
  accept: Acceptance
): boolean => {
  const {files, isEveryFile} = runSecuritySet(summary.findings);

  return (
    isEveryFile ||
    files.has(comparableFile(accept.finding.file)) ||
    summary.findings.some(
      (finding) =>
        finding.isSecurity &&
        (finding.summary === accept.finding.summary ||
          finding.id === acceptKey(accept))
    )
  );
};

// Whether this run fixed the accepted defect, at any severity.
const isFixed = (
  summary: AuditSummary,
  accepts: readonly Acceptance[],
  accept: Acceptance
): boolean =>
  summary.findings.some(
    (finding) =>
      finding.outcome === 'fixed' &&
      isSameDefect(accept, finding) &&
      isOnItsLine(accepts, accept, finding)
  );

const severityRank = (accept: Acceptance): number =>
  severities.indexOf(accept.finding.severity);

// The defect each accept stands for: its file, summary and line. Nothing ties
// an accept on one head to one on another, so accepts at different lines stay
// apart: a defect whose line moved may list twice, which hides nothing, while
// merging them could hide a second kept defect.
const defectKey = ({finding}: Acceptance): string =>
  `${finding.file}\n${finding.summary}\n${finding.line ?? 0}`;

// Every head's accepts that settle here. A summary that carries neither set has
// only this head's `accepted`.
const settlingOf = (summary: AuditSummary): readonly Acceptance[] =>
  summary.everyAccept === undefined && summary.headAccepts === undefined ?
    summary.accepted
  : settlingAccepts(summary);

// The accepts that may still stand in the code: those that settle, less one
// whose defect this run fixed. A defect accepted at one line on more than one
// head keeps its most severe accept, so it shows once.
const standingAccepts = (summary: AuditSummary): Acceptance[] => {
  const accepts = settlingOf(summary);
  const standing = accepts.filter(
    (accept) => !isFixed(summary, accepts, accept)
  );
  const byDefect = new Map<string, Acceptance>();

  for (const accept of standing) {
    const defect = defectKey(accept);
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

const keptRows = (summary: AuditSummary): LeftRow[] => {
  const accepts = settlingOf(summary);

  return [
    ...summary.leftovers
      .filter((entry) => !isTriagedTag(entry.tag))
      .map(leftoverRow),
    ...standingAccepts(summary)
      .filter(
        (accept) =>
          !accept.finding.isSecurity &&
          !isHeldAsSecurity(summary, accept) &&
          !isShownOrGone(summary, accepts, accept) &&
          !isListedDescription(summary, accept)
      )
      .map(acceptedRow),
  ];
};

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
  const leftovers = renderLeftovers(summary.leftovers);
  // Read back as `/gaia-residue` reads the posted comment, so the closing
  // lines promise only what it offers.
  const {entries, malformed} = attributeBody(
    residueText('', [
      {
        authorAssociation: 'OWNER',
        body: [SUMMARY_MARKER, ...deferred, leftovers].join('\n'),
      },
    ])
  );
  const hasRows = kept.length > 0 || entries.length > 0 || malformed.length > 0;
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
    leftovers,
    ...(entries.length > 0 ? ['', RESIDUE_NEXT_STEP] : []),
    ...(malformed.length > 0 ? ['', UNOFFERED_NEXT_STEP] : []),
  ];
};
