/**
 * The accepted defects a run leaves, one for each file and summary. A finding
 * is tied to one as the driver settles it: by those, by an echoed key, or by
 * the text a prose finding quotes, and never by its line (`matchingAccept`). A
 * contradiction's quoted text ties it too, though the driver never settles by
 * it, and it ends no row where a person accepted that text under two summaries:
 * the quote does not say which one a finding is about. Each names every line it
 * was accepted at, at its highest severity. A finding of this run ends it only
 * when no single head accepted it at more than one line.
 *
 * Both limits on lines come from accepts recording nothing but a line to tell
 * two defects under one summary apart. Accepted at several lines on one head, a
 * fix cannot be tied to one of them, so all of them stay listed, the fixed one
 * included. Two defects accepted on two heads look like one whose line moved,
 * so a fix of either drops both.
 */
import {isAcceptedFinding, isSameContent} from './accept.js';
import type {Acceptance} from './accept.js';
import {isSameProseQuote, readProseSummary} from './prose-summary.js';
import type {Finding} from './state.js';
import {severities} from './state.js';

export type AcceptedDefect = {
  /** The most severe accept. */
  accept: Acceptance;
  accepts: readonly Acceptance[];
  /** The most lines any one head accepted it at. */
  count: number;
  /** The impact of the most severe accept that has one. */
  impact?: string;
  /** Another accepted defect is a contradiction that quotes the same text. */
  isQuoteShared: boolean;
  /** Every accepted line, ascending; 0 for none. */
  lines: readonly number[];
};

const severityRank = ({finding}: Acceptance): number =>
  severities.indexOf(finding.severity);

const distinctLines = (accepts: readonly Acceptance[]): number[] => [
  ...new Set(accepts.map(({finding}) => finding.line ?? 0)),
];

// Whether `finding` is a contradiction quoting the text one of `accepts` quotes,
// in the same file. That settles nothing, but says which row it may be about:
// without it, a fix worded another way never ends the row.
const isSameQuoteIn = (
  accepts: readonly Acceptance[],
  {file, summary}: Pick<Finding, 'file' | 'summary'>
): boolean =>
  file !== '' &&
  readProseSummary(summary)?.criterion === 'consistent' &&
  accepts.some(
    ({finding}) =>
      finding.file === file && isSameProseQuote(finding.summary, summary)
  );

const defectOf = (
  first: Acceptance,
  accepts: readonly Acceptance[],
  others: readonly Acceptance[]
): AcceptedDefect => {
  const lines = distinctLines(accepts);
  const bySeverity = accepts.toSorted(
    (one, other) => severityRank(one) - severityRank(other)
  );
  const impact = bySeverity.find((accept) => accept.impact)?.impact;

  return {
    accept: bySeverity[0] ?? first,
    accepts,
    count: Math.max(
      ...accepts.map(
        ({head}) =>
          distinctLines(accepts.filter((other) => other.head === head)).length
      )
    ),
    ...(impact === undefined ? {} : {impact}),
    isQuoteShared: others.some(({finding}) => isSameQuoteIn(accepts, finding)),
    lines: lines.toSorted((one, other) => one - other),
  };
};

/** The defects `accepts` name, in the order each first appears. */
export const acceptedDefects = (
  accepts: readonly Acceptance[]
): AcceptedDefect[] =>
  accepts.flatMap((accept, index) => {
    const same = accepts.filter((other) =>
      isSameContent(other.finding, accept.finding)
    );

    return accepts.indexOf(same[0] ?? accept) === index ?
        [
          defectOf(
            accept,
            same,
            accepts.filter((other) => !same.includes(other))
          ),
        ]
      : [];
  });

// Whether `finding` is on the defect by more than a contradiction's quoted text.
const isProvenOn = (
  {accept, accepts}: AcceptedDefect,
  finding: Finding
): boolean =>
  isSameContent(accept.finding, finding) || isAcceptedFinding(accepts, finding);

/**
 * The findings that may be on `defect`. The same content, or a contradiction
 * quoting the same text in the same file, counts at any severity; an echoed key,
 * or another prose finding's quoted text, counts only as the driver settles by
 * it, since a review can echo a key on another defect.
 */
export const findingsOn = (
  defect: AcceptedDefect,
  findings: readonly Finding[]
): Finding[] =>
  findings.filter(
    (finding) =>
      isProvenOn(defect, finding) || isSameQuoteIn(defect.accepts, finding)
  );

/**
 * The findings that end `defect`'s row when one is fixed, disputed or listed
 * elsewhere: those on it, or none when a finding cannot be tied to one of its
 * lines. One tied only by a quote ends none where the quote is shared.
 */
export const findingsEnding = (
  defect: AcceptedDefect,
  findings: readonly Finding[]
): Finding[] => {
  if (defect.count > 1) return [];

  return defect.isQuoteShared ?
      findings.filter((finding) => isProvenOn(defect, finding))
    : findingsOn(defect, findings);
};
