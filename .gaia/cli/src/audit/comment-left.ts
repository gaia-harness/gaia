/**
 * The summary comment's residuals list: the problems still in the code after
 * merge that the comment does not withhold as security, one row each with its
 * reason tag, then, on an unattended run only,
 * the closing lines: one when `/gaia-residue` can offer a row, one when it
 * cannot. The keyed rows sit in the deferred and leftovers spans the residue tally reads; a row a person kept has no key
 * and sits outside both, so it never returns for triage.
 */
import path from 'node:path';
import {attributeBody, CANON_RESIDUALS} from '../residue/attribution.js';
import {leftRowLines} from '../residue/left-row.js';
import type {LeftRow} from '../residue/left-row.js';
import {
  leftoverRow,
  renderLeftovers,
  residueText,
  SUMMARY_MARKER,
} from '../residue/leftovers.js';
import {acceptedDefects, findingsEnding, findingsOn} from './accept-defects.js';
import type {AcceptedDefect} from './accept-defects.js';
import {acceptKey, isAcceptedFinding} from './accept.js';
import {
  descriptionFindings,
  settlingOf,
  unfixedOutcomes,
} from './comment-attention.js';
import {deferredFindings, deferredSection} from './comment-deferred.js';
import {rowLocation} from './comment-format.js';
import {findingLabel, leftoverLabel, narrowPlan} from './comment-labels.js';
import type {ResidualCounts} from './comment-opening.js';
import {
  keptRowSecuritySet,
  publicCarried,
  publishedSecuritySet,
} from './comment-withheld.js';
import type {AuditSummary} from './comment.js';
import {asPriorFinding} from './parked-minors.js';
import {isTriagedTag, REASON_TAGS} from './reason-tags.js';
import {uncheckedPriors} from './record-tier-fields.js';
import type {RecordFinding} from './record.js';
import {
  comparableFile,
  hasSecurityWords,
  holdsSecurity,
  isCoveredBy,
  statedProblem,
} from './run-security.js';
import type {RunSecuritySet} from './run-security.js';
import {isStandingSecurity} from './security-record.js';
import type {Finding, Leftover} from './state.js';

// One level under the comment's own heading.
const RESIDUALS_HEADING = `#${CANON_RESIDUALS}`;

export const RESIDUE_NEXT_STEP =
  'Run /gaia-residue after merging to decide on these.';

export const UNOFFERED_NEXT_STEP =
  '/gaia-residue cannot offer a row whose file or line number is missing or unusable; decide on those here.';

const acceptedRow = ({
  accept: {finding},
  impact,
  lines: [line = 0, ...otherLines],
}: AcceptedDefect): LeftRow => ({
  file: finding.file || '-',
  ...(impact === undefined ? {} : {impact}),
  lines: [line, ...otherLines],
  severity: finding.severity,
  summary: finding.summary,
  tag: REASON_TAGS.kept,
});

const hasEnded = (
  summary: AuditSummary,
  defect: AcceptedDefect,
  ending: Finding['outcome']
): boolean =>
  findingsEnding(defect, summary.findings).some(
    ({outcome}) => outcome === ending
  );

// Whether an earlier run fixed the defect and this narrow one did not raise it
// again. The same words left standing beside the fix were raised after it, and
// an accept given after that run says the fix did not hold; one with no
// readable time may have been.
const wasFixedEarlier = (
  summary: AuditSummary,
  defect: AcceptedDefect
): boolean => {
  const plan = narrowPlan(summary);

  if (plan === undefined) return false;

  const recordedAt = Date.parse(plan.recordedAt ?? '');
  const priors = findingsEnding(
    defect,
    plan.priorFindings.map(asPriorFinding)
  ).filter(({summary: words}) => words === defect.accept.finding.summary);

  return (
    defect.accepts.every(({at = ''}) => Date.parse(at) <= recordedAt) &&
    priors.length > 0 &&
    priors.every(({outcome}) => outcome === 'fixed') &&
    findingsOn(defect, summary.findings).length === 0
  );
};

// The accepted defects that may still stand in the code: all but those this
// run or an earlier one fixed.
const standingDefects = (summary: AuditSummary): AcceptedDefect[] =>
  acceptedDefects(settlingOf(summary)).filter(
    (defect) =>
      !hasEnded(summary, defect, 'fixed') && !wasFixedEarlier(summary, defect)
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

// This run's security findings that state the accepted problem or carry its
// key, at any severity and in any file.
const securityFindingsOn = (
  summary: AuditSummary,
  defect: AcceptedDefect
): Finding[] =>
  summary.findings.filter(
    (finding) =>
      finding.isSecurity &&
      (statedProblem(finding.summary) ===
        statedProblem(defect.accept.finding.summary) ||
        isKeyOf(defect, finding.id))
  );

// Whether the accept's own kept row is withheld: its words, or the new ones
// this run raised it under, are a security finding's, or its file holds one, of
// this run or accepted by a person on any head. An accept keeps its file as
// cited, with no tracked file, and `comparableFile` cuts some real paths short,
// so a citation that contains a security file also counts: one too many
// withheld is the safe direction.
const isWithheld = (
  summary: AuditSummary,
  defect: AcceptedDefect,
  set: RunSecuritySet
): boolean => {
  const {file, summary: words} = defect.accept.finding;

  return (
    set.isEveryFile ||
    set.files.has(comparableFile(file)) ||
    [...set.files].some((securityFile) =>
      path.posix.normalize(file).includes(securityFile)
    ) ||
    securityFindingsOn(summary, defect).length > 0 ||
    [
      words,
      ...findingsOn(defect, summary.findings).map((finding) => finding.summary),
    ].some((text) => hasSecurityWords(set, text))
  );
};

// A clean run lists its description findings in their own section, so an
// accept on one listed there adds no kept row.
const isListedDescription = (
  summary: AuditSummary,
  defect: AcceptedDefect
): boolean =>
  summary.verdict === 'clean' &&
  descriptionFindings(summary, publicCarried(summary)).some(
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

// The leftovers whose words are not a security finding's.
const publicLeftovers = (summary: AuditSummary): Leftover[] => {
  const set = publishedSecuritySet(summary);

  return summary.leftovers.filter(
    (entry) => !hasSecurityWords(set, entry.summary)
  );
};

const rowKey = (location: string, words: string): string =>
  `${location}\0${words}`;

/**
 * An earlier run's unfixed findings this run left unchecked and the comment
 * withholds as security: the ones the set covers, or every one when this run
 * raised a security finding, which empties the carried list
 * (`carriedFindings`). No finding of this run counts them. One with a public
 * leftover row is shown, not withheld, and one a person's accept settles is
 * `keptSecurityLines`' to count.
 */
export const withheldPriors = (summary: AuditSummary): Finding[] => {
  const set = publishedSecuritySet(summary);
  const accepts = settlingOf(summary);
  const dropsEveryPrior = holdsSecurity(summary.findings);
  const shown = new Set(
    publicLeftovers(summary).map((entry) =>
      rowKey(`${entry.path}:${entry.line}`, entry.summary)
    )
  );

  return uncheckedPriors(summary)
    .map(asPriorFinding)
    .filter(
      (finding) =>
        (finding.outcome === 'deferred' ||
          unfixedOutcomes.has(finding.outcome)) &&
        (dropsEveryPrior || isCoveredBy(set, finding)) &&
        !shown.has(rowKey(rowLocation(finding), finding.summary)) &&
        !isAcceptedFinding(accepts, finding)
    )
    .map((finding) => ({...finding, isSecurity: true}));
};

/** How many rows the comment withholds as security that no finding of this run counts. */
export const withheldRowCount = (summary: AuditSummary): number => {
  const set = publishedSecuritySet(summary);
  const priors = withheldPriors(summary);
  const counted = new Set(
    [...summary.findings.filter(isStandingSecurity), ...priors].map((finding) =>
      rowKey(rowLocation(finding), finding.summary)
    )
  );
  const uncounted = summary.leftovers
    .filter((entry) => hasSecurityWords(set, entry.summary))
    .map((entry) => rowKey(`${entry.path}:${entry.line}`, entry.summary))
    .filter((row) => !counted.has(row));

  return priors.length + new Set(uncounted).size;
};

const keptRows = (summary: AuditSummary): LeftRow[] => {
  const set = keptRowSecuritySet(summary);

  return [
    ...publicLeftovers(summary)
      .filter((entry) => !isTriagedTag(entry.tag))
      .map((entry) => leftoverRow(entry, leftoverLabel(summary, entry))),
    ...standingDefects(summary)
      .filter(
        (defect) =>
          !isWithheld(summary, defect, set) &&
          !hasEnded(summary, defect, 'disputed') &&
          !isShown(summary, defect) &&
          !isListedDescription(summary, defect)
      )
      .map(acceptedRow),
  ];
};

/**
 * The kept line, a count of the accepted findings the kept rows withhold: the
 * security ones, and any other, unless this run lists that one itself or counts
 * it among its own diverted findings.
 */
export const keptSecurityLines = (summary: AuditSummary): string[] => {
  const set = keptRowSecuritySet(summary);
  const count = standingDefects(summary)
    .filter(
      (defect) =>
        defect.accepts.some(({finding}) => finding.isSecurity) ||
        (isWithheld(summary, defect, set) &&
          !hasEnded(summary, defect, 'disputed') &&
          !isShown(summary, defect) &&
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
 * `carried` holds the carried findings the comment may show (`publicCarried`).
 * `counts` is what the sentence under the comment's heading reports.
 */
export const leftSection = (
  summary: AuditSummary,
  carried: readonly RecordFinding[]
): {counts: ResidualCounts; lines: string[]} => {
  const {findings, isUnattended, links} = summary;
  const left = publicLeftovers(summary);
  const keptList = keptRows(summary);
  const kept = keptList.flatMap((row) => leftRowLines(row, links));
  const standing = standingDefects(summary).flatMap(({accepts}) => accepts);
  // A deferred finding a person accepted is kept, so it gets the accept's row
  // and no debt key.
  const isKept = (finding: Finding): boolean =>
    isAcceptedFinding(standing, finding);
  const deferred = deferredSection(findings, carried, {
    isKept,
    labelOf: (finding) => findingLabel(summary, finding),
    ...(links === undefined ? {} : {links}),
  });
  const triaged = left.filter((entry) => isTriagedTag(entry.tag));
  const leftovers = renderLeftovers(left, {
    labelOf: (entry) => leftoverLabel(summary, entry),
    ...(links === undefined ? {} : {links}),
  });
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
  // this list, but the sentence may not then say nothing is left.
  const hasSecurityLeft =
    keptSecurityLines(summary).length > 0 ||
    withheldRowCount(summary) > 0 ||
    findings.some(isStandingSecurity);
  const severities = [
    ...keptList.map(({severity}) => severity),
    ...deferredFindings(findings, carried, isKept).map(
      ({severity}) => severity
    ),
    ...triaged.map(({severity}) => severity),
  ];

  return {
    counts: {
      hasDescriptionLeft: descriptionFindings(summary, carried).length > 0,
      hasSecurityLeft,
      severities,
    },
    lines: [
      ...(hasRows ? [RESIDUALS_HEADING, ''] : []),
      ...kept,
      ...deferred,
      leftovers,
      ...(isUnattended && entries.length > 0 ? ['', RESIDUE_NEXT_STEP] : []),
      ...(isUnattended && hasUnoffered ? ['', UNOFFERED_NEXT_STEP] : []),
    ],
  };
};
