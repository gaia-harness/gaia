/**
 * The summary comment's closing list: every problem still in the code after
 * merge, one row each with its reason tag, then the closing lines: one when
 * `/gaia-residue` can offer a row, one when it cannot. The keyed rows sit in the deferred
 * and leftovers spans the residue tally reads; a row a person kept has no key
 * and sits outside both, so it never returns for triage.
 */
import path from 'node:path';
import {attributeBody, CANON_RESIDUALS} from '../residue/attribution.js';
import type {LeftRow} from '../residue/leftovers.js';
import {
  leftoverRow,
  leftRowLines,
  renderLeftovers,
  residueText,
  SUMMARY_MARKER,
} from '../residue/leftovers.js';
import {acceptedDefects, findingsEnding, findingsOn} from './accept-defects.js';
import type {AcceptedDefect} from './accept-defects.js';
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

// One level below the comment's own heading.
const RESIDUALS_HEADING = `#${CANON_RESIDUALS}`;

/** The residuals list's one line when a clean run left nothing unfixed. */
export const NO_RESIDUALS = 'No residuals: nothing found was left unfixed.';

export const RESIDUE_NEXT_STEP =
  'Run /gaia-residue after merging to decide on these.';

export const UNOFFERED_NEXT_STEP =
  '/gaia-residue cannot offer a row whose file or line number is missing or unusable; decide on those here.';

const acceptedRow = ({
  accept: {finding},
  impact,
  lines: [line = 0, ...otherLines],
}: AcceptedDefect): LeftRow => ({
  ...(impact === undefined ? {} : {impact}),
  location: [rowLocation({file: finding.file, line}), ...otherLines].join(', '),
  severity: finding.severity,
  summary: finding.summary,
  tag: REASON_TAGS.kept,
});

// Every head's accepts that settle here. A summary that carries neither set has
// only this head's `accepted`.
const settlingOf = (summary: AuditSummary): readonly Acceptance[] =>
  summary.everyAccept === undefined && summary.headAccepts === undefined ?
    summary.accepted
  : settlingAccepts(summary);

const hasEnded = (
  summary: AuditSummary,
  defect: AcceptedDefect,
  ending: Finding['outcome']
): boolean =>
  findingsEnding(defect, summary.findings).some(
    ({outcome}) => outcome === ending
  );

// The accepted defects that may still stand in the code: all but those this
// run fixed.
const standingDefects = (summary: AuditSummary): AcceptedDefect[] =>
  acceptedDefects(settlingOf(summary)).filter(
    (defect) => !hasEnded(summary, defect, 'fixed')
  );

// A rerun that ends on a person's accepts reruns no stage, so its kept
// findings arrive only as accepts. A run that settles its leftovers lists an
// accepted finding it raised again as a kept leftover, maybe under a new
// summary, so the accept adds no row. A refuted one still gets its row on a
// clean run: the challenger reads the accept as a ruling, so a refutation may
// rest on the person's decision. A run that parks lists a refuted or unfixed
// one in its own section, so the accept adds no second row; one that parks
// before raising it keeps the accept's own row. A finding never counts as
// showing accepts at several lines on one head (`findingsEnding`).
const isShown = (summary: AuditSummary, defect: AcceptedDefect): boolean =>
  findingsEnding(defect, summary.findings).some(
    (finding) =>
      (summary.verdict !== 'clean' &&
        (finding.outcome === 'refuted' ||
          unfixedOutcomes.has(finding.outcome))) ||
      summary.leftovers.some(
        (entry) =>
          entry.tag === REASON_TAGS.kept &&
          entry.path === (finding.file || '-') &&
          entry.line === (finding.line ?? 0) &&
          entry.summary === finding.summary
      )
  );

const isKeyOf = ({accepts}: AcceptedDefect, id: string | undefined): boolean =>
  accepts.some((accept) => acceptKey(accept) === id);

// This run's security findings under the accepted words or their key, at any
// severity and in any file.
const securityFindingsOn = (
  summary: AuditSummary,
  defect: AcceptedDefect
): Finding[] =>
  summary.findings.filter(
    (finding) =>
      finding.isSecurity &&
      (finding.summary === defect.accept.finding.summary ||
        isKeyOf(defect, finding.id))
  );

// Whether a person accepted a finding under these words as security, on any
// head and in any file. An accept that settles nothing here still counts.
const isAcceptedAsSecurity = (summary: AuditSummary, words: string): boolean =>
  [
    ...summary.accepted,
    ...(summary.everyAccept ?? []),
    ...(summary.headAccepts ?? []),
  ].some(({finding}) => finding.isSecurity && finding.summary === words);

// Whether the accept's own kept row is withheld: a person accepted its words, or
// the new ones this run raised it under, as security, or this run holds it as
// security, by its file or by a finding on it. An accept keeps its file as
// cited, with no tracked file, and `comparableFile` cuts some real paths short,
// so a citation that contains a security file also counts: one too many
// withheld is the safe direction.
const isWithheld = (summary: AuditSummary, defect: AcceptedDefect): boolean => {
  const {files, isEveryFile} = runSecuritySet(summary.findings);
  const {file, summary: words} = defect.accept.finding;

  return (
    isEveryFile ||
    files.has(comparableFile(file)) ||
    [...files].some((securityFile) =>
      path.posix.normalize(file).includes(securityFile)
    ) ||
    securityFindingsOn(summary, defect).length > 0 ||
    [
      words,
      ...findingsOn(defect, summary.findings).map((finding) => finding.summary),
    ].some((text) => isAcceptedAsSecurity(summary, text))
  );
};

// A clean run lists its description findings in their own section, so an
// accept on one listed there adds no kept row.
const isListedDescription = (
  summary: AuditSummary,
  defect: AcceptedDefect
): boolean =>
  summary.verdict === 'clean' &&
  descriptionFindings(summary, carriedFindings(summary)).some(
    // The same defect at any severity, or one this run settled under the
    // accept's echoed key, which `Settled by an earlier accept` pairs with the
    // accepted summary. Any other key match keeps the kept row, so a key
    // echoed on the wrong defect is still seen.
    (finding) =>
      finding.file === defect.accept.finding.file &&
      (finding.summary === defect.accept.finding.summary ||
        ('echoedAccept' in finding &&
          finding.echoedAccept !== undefined &&
          isKeyOf(defect, finding.id)))
  );

const keptRows = (summary: AuditSummary): LeftRow[] => [
  ...summary.leftovers
    .filter(
      (entry) =>
        !isTriagedTag(entry.tag) &&
        !isAcceptedAsSecurity(summary, entry.summary)
    )
    .map(leftoverRow),
  ...standingDefects(summary)
    .filter(
      (defect) =>
        !isWithheld(summary, defect) &&
        !hasEnded(summary, defect, 'disputed') &&
        !isShown(summary, defect) &&
        !isListedDescription(summary, defect)
    )
    .map(acceptedRow),
];

/**
 * The kept line, a count of the accepted findings the kept rows withhold: the
 * security ones, and any other, unless this run counts that one among its own
 * diverted findings.
 */
export const keptSecurityLines = (summary: AuditSummary): string[] => {
  const count = standingDefects(summary)
    .filter(
      (defect) =>
        defect.accepts.some(({finding}) => finding.isSecurity) ||
        (isWithheld(summary, defect) &&
          !hasEnded(summary, defect, 'disputed') &&
          !securityFindingsOn(summary, defect).some(isStandingSecurity))
    )
    .reduce((total, defect) => total + defect.count, 0);

  if (count === 0) return [];

  const noun =
    count === 1 ? 'a security finding' : `${count} security findings`;

  return [`Kept by decision: ${noun} (recorded locally).`];
};

/**
 * The whole list, spans last but for the closing lines: the residue tally reads
 * each span from its last marker, so no model-written text may follow one.
 * `carried` holds the earlier run's deferred findings a narrow run kept.
 */
export const leftSection = (
  summary: AuditSummary,
  carried: readonly RecordFinding[]
): string[] => {
  const kept = keptRows(summary).flatMap(leftRowLines);
  const standing = standingDefects(summary).flatMap(({accepts}) => accepts);
  // A deferred finding a person accepted is kept, so it gets the accept's row
  // and no debt key.
  const deferred = deferredSection(summary.findings, carried, (finding) =>
    isAcceptedFinding(standing, finding)
  );
  const leftovers = renderLeftovers(summary.leftovers);
  // Read back as `/gaia-residue` reads the posted comment, so the closing
  // lines promise only what it offers.
  const {entries, keyless, malformed} = attributeBody(
    residueText('', [
      {
        authorAssociation: 'OWNER',
        body: [SUMMARY_MARKER, ...deferred, leftovers].join('\n'),
      },
    ])
  );
  // A path or line the key grammar refuses leaves its row with no key to read.
  const hasUnoffered = malformed.length > 0 || keyless.length > 0;
  const hasRows = kept.length > 0 || entries.length > 0 || hasUnoffered;
  // A security finding still in the code is listed only as a count, outside
  // this list, but the list may not then say nothing is left.
  const hasSecurityLeft =
    keptSecurityLines(summary).length > 0 ||
    summary.findings.some(isStandingSecurity);

  return [
    ...(hasRows ? [RESIDUALS_HEADING, '']
    : summary.verdict === 'clean' && !hasSecurityLeft ? [NO_RESIDUALS, '']
    : []),
    ...kept,
    ...deferred,
    leftovers,
    ...(entries.length > 0 ? ['', RESIDUE_NEXT_STEP] : []),
    ...(hasUnoffered ? ['', UNOFFERED_NEXT_STEP] : []),
  ];
};
