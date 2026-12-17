/**
 * The summary comment's closing list: every problem still in the code after
 * merge, one row each with its reason tag, then the closing lines: one when
 * `/gaia-residue` can offer a row, one when it cannot. The keyed rows sit in the deferred
 * and leftovers spans the residue tally reads; a row a person kept has no key
 * and sits outside both, so it never returns for triage.
 */
import path from 'node:path';
import {attributeBody} from '../residue/attribution.js';
import type {LeftRow} from '../residue/leftovers.js';
import {
  leftoverRow,
  leftRowLines,
  renderLeftovers,
  residueText,
  SUMMARY_MARKER,
} from '../residue/leftovers.js';
import {acceptedDefects, isAcceptedDefect} from './accept-defects.js';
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

const LEFT_HEADING = 'Left in the code after merge:';

const NOTHING_LEFT = 'Nothing is left in the code after merge.';

export const RESIDUE_NEXT_STEP =
  'Run /gaia-residue after merging to decide on these.';

export const UNOFFERED_NEXT_STEP =
  '/gaia-residue cannot offer a row whose file or line number is missing or unusable; decide on those here.';

const acceptedRow = ({
  accept: {finding, impact},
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

// This run's findings on the defect `accept` names.
const findingsOn = (summary: AuditSummary, accept: Acceptance): Finding[] => {
  const accepts = settlingOf(summary);

  return summary.findings.filter((finding) =>
    isAcceptedDefect(accepts, accept, finding)
  );
};

// The accepts that may still stand in the code: those that settle, less one
// whose defect this run fixed.
const standingAccepts = (summary: AuditSummary): Acceptance[] =>
  settlingOf(summary).filter(
    (accept) =>
      !findingsOn(summary, accept).some(({outcome}) => outcome === 'fixed')
  );

const isDisputed = (summary: AuditSummary, accept: Acceptance): boolean =>
  findingsOn(summary, accept).some(({outcome}) => outcome === 'disputed');

// A rerun that ends on a person's accepts reruns no stage, so its kept
// findings arrive only as accepts. A run that settles its leftovers lists an
// accepted finding it raised again as a kept leftover, maybe under a new
// summary, so the accept adds no row. A refuted one still gets its row on a
// clean run: the challenger reads the accept as a ruling, so a refutation may
// rest on the person's decision. A run that parks lists a refuted or unfixed
// one in its own section, so the accept adds no second row; one that parks
// before raising it keeps the accept's own row.
const isShown = (summary: AuditSummary, accept: Acceptance): boolean =>
  findingsOn(summary, accept).some(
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

// This run's security findings under the accept's words or its key, at any
// severity and in any file.
const securityFindingsOn = (
  summary: AuditSummary,
  accept: Acceptance
): Finding[] =>
  summary.findings.filter(
    (finding) =>
      finding.isSecurity &&
      (finding.summary === accept.finding.summary ||
        finding.id === acceptKey(accept))
  );

// Whether the comment shows none of the accept's text: a person accepted it, or
// another in its file under the same words, as security, or this run holds it as security,
// by its file or by a finding on it. An accept records no tracked file, and
// `comparableFile` cuts some real paths short, so its file is also compared as
// written.
const isWithheld = (summary: AuditSummary, accept: Acceptance): boolean => {
  const {files, isEveryFile} = runSecuritySet(summary.findings);
  const {file} = accept.finding;

  return (
    isEveryFile ||
    files.has(comparableFile(file)) ||
    files.has(path.posix.normalize(file)) ||
    securityFindingsOn(summary, accept).length > 0 ||
    settlingOf(summary).some(
      ({finding}) =>
        finding.isSecurity &&
        finding.file === file &&
        finding.summary === accept.finding.summary
    )
  );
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
  ...acceptedDefects(
    standingAccepts(summary).filter(
      (accept) =>
        !isWithheld(summary, accept) &&
        !isDisputed(summary, accept) &&
        !isShown(summary, accept) &&
        !isListedDescription(summary, accept)
    )
  ).map(acceptedRow),
];

/**
 * The kept line for accepted findings whose detail stays local: the security
 * ones, and any other this run withholds, unless it counts that one among its
 * own diverted findings.
 */
export const keptSecurityLines = (summary: AuditSummary): string[] => {
  const count = acceptedDefects(
    standingAccepts(summary).filter(
      (accept) =>
        accept.finding.isSecurity ||
        (isWithheld(summary, accept) &&
          !isDisputed(summary, accept) &&
          !securityFindingsOn(summary, accept).some(isStandingSecurity))
    )
  ).length;

  if (count === 0) return [];

  const noun =
    count === 1 ? 'a security finding' : `${count} security findings`;

  return [`Kept by decision: ${noun} (recorded locally, not shown).`];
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
  // A deferred finding a person accepted is kept, so it gets the accept's row
  // and no debt key.
  const deferred = deferredSection(summary.findings, carried, (finding) =>
    isAcceptedFinding(standingAccepts(summary), finding)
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
    ...(hasRows ? [LEFT_HEADING, '']
    : summary.verdict === 'clean' && !hasSecurityLeft ? [NOTHING_LEFT, '']
    : []),
    ...kept,
    ...deferred,
    leftovers,
    ...(entries.length > 0 ? ['', RESIDUE_NEXT_STEP] : []),
    ...(hasUnoffered ? ['', UNOFFERED_NEXT_STEP] : []),
  ];
};
