/**
 * The summary's residuals list: the problems still in the code after
 * merge that the summary does not withhold as security, one row each with its
 * reason tag, then, on an unattended run only,
 * the closing lines: one when `/gaia-residue` can offer a row, one when it
 * cannot. The keyed rows sit in the deferred and leftovers spans the residue tally reads; a row a person kept has no key
 * and sits outside both, so it never returns for triage.
 */
import {attributeBody, CANON_RESIDUALS} from '../residue/attribution.js';
import {leftRowLines} from '../residue/left-row.js';
import type {LeftRow} from '../residue/left-row.js';
import {
  leftoverRow,
  renderLeftovers,
  residueText,
  SUMMARY_MARKER,
} from '../residue/leftovers.js';
import type {AcceptedDefect} from './accept-defects.js';
import {isAcceptedFinding} from './accept.js';
import {
  hasEnded,
  isKeyOf,
  isShown,
  isWithheld,
  keptUncounted,
  standingDefects,
} from './comment-accepted.js';
import {
  descriptionFindings,
  noteWithAccept,
  settlingOf,
  unfixedOutcomes,
} from './comment-attention.js';
import {deferredFindings, deferredSection} from './comment-deferred.js';
import {isLeftoverOf, rowLocation} from './comment-format.js';
import {findingLabel, leftoverLabel} from './comment-labels.js';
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
import {hasSecurityWords, holdsSecurity, isCoveredBy} from './run-security.js';
import {isStandingSecurity, problemKey} from './security-record.js';
import type {Finding, Leftover} from './state.js';

// One level under the summary's own heading.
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
  ...(finding.requirement === undefined ?
    {}
  : {requirement: finding.requirement.text}),
  severity: finding.severity,
  summary: finding.summary,
  tag: REASON_TAGS.kept,
});

// A clean run lists its description findings in their own section, so an
// accept on one listed there adds no kept row.
const isListedDescription = (
  summary: AuditSummary,
  defect: AcceptedDefect
): boolean =>
  summary.verdict === 'clean' &&
  descriptionFindings(summary, publicCarried(summary)).some(
    // The same defect at any severity, or one this run settled under the
    // accept's echoed key, whose description row names the accepted summary.
    // Any other key match keeps the kept row, so a key echoed on the wrong
    // defect is still seen.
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
 * An earlier run's unfixed findings this run left unchecked and the summary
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

/**
 * The withheld security findings no accept settles that the record can hold only
 * as a count: this run's own, and an earlier run's once this run raised a
 * security finding, since the record then carries none. A park's stopping
 * findings are left out: its rerun needs each accepted, and `keptSecurityLines`
 * then counts them.
 */
const withheldStanding = (summary: AuditSummary): Finding[] => {
  const accepts = settlingOf(summary);
  const own = summary.findings.filter(
    (finding) =>
      isStandingSecurity(finding) &&
      !isAcceptedFinding(accepts, finding) &&
      !summary.stoppingFindings.some(
        (stopping) =>
          stopping.id === finding.id &&
          stopping.file === finding.file &&
          stopping.summary === finding.summary
      )
  );

  return holdsSecurity(summary.findings) ?
      [...own, ...withheldPriors(summary)]
    : own;
};

/** How many findings `withheldStanding` gives, with those an accepted park withheld. */
export const withheldStandingCount = (summary: AuditSummary): number =>
  withheldStanding(summary).length + (summary.withheldDeferred ?? 0);

/** The `problemKey` of each finding `withheldStandingCount` counts that has one, as far as an accepted park recorded its own. */
export const withheldProblems = (summary: AuditSummary): string[] => [
  ...withheldStanding(summary)
    .map(problemKey)
    .filter((key) => key !== undefined),
  ...(summary.withheldProblems ?? []),
];

/**
 * How many rows the summary withholds as security that no finding of this run
 * counts, those an accepted park withheld included.
 */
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

  return (
    priors.length + new Set(uncounted).size + (summary.withheldDeferred ?? 0)
  );
};

const keptRows = (summary: AuditSummary): LeftRow[] => {
  const set = keptRowSecuritySet(summary);

  return [
    ...publicLeftovers(summary)
      .filter((entry) => !isTriagedTag(entry.tag))
      .map((entry) => ({
        ...leftoverRow(entry, leftoverLabel(summary, entry)),
        ...noteWithAccept(
          undefined,
          summary.findings.find(
            (finding) => !finding.isSecurity && isLeftoverOf(entry, finding)
          ) ?? {}
        ),
      })),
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

/** The kept line: a count of the accepted findings only it reports (`keptUncounted`). */
export const keptSecurityLines = (summary: AuditSummary): string[] => {
  const set = keptRowSecuritySet(summary);
  const count = standingDefects(summary).reduce(
    (total, defect) => total + keptUncounted(summary, defect, set),
    0
  );

  if (count === 0) return [];

  const noun =
    count === 1 ? 'a security finding' : `${count} security findings`;

  return [`Kept by decision: ${noun} (recorded locally).`];
};

/**
 * The whole list, spans last but for the closing lines: the residue tally reads
 * each span from its last marker, so no model-written text may follow one.
 * `carried` holds the carried findings the summary may show (`publicCarried`).
 * `counts` is what the sentence under the summary's heading reports.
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
