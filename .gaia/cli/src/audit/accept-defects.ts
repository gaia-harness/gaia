/**
 * The accepted defects a run leaves, one for each file and summary. A finding
 * is tied to one as the driver settles it: by those, by an echoed key, or by
 * the text a prose finding quotes, and never by its line (`matchingAccept`). A
 * contradiction's quoted text ties it too, though the driver never settles by
 * it. Each names every line it was accepted at, at its highest severity. A
 * finding of this run ends it only when no single head accepted it at more than
 * one line.
 *
 * Both limits come from accepts recording nothing but a line to tell two
 * defects under one summary apart. Accepted at several lines on one head, a
 * fix cannot be tied to one of them, so all of them stay listed, the fixed one
 * included. Two defects accepted on two heads look like one whose line moved,
 * so a fix of either drops both.
 */
import {isAcceptedFinding} from './accept.js';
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
  /** Every accepted line, ascending; 0 for none. */
  lines: readonly number[];
};

type Named = Pick<Finding, 'file' | 'id' | 'summary'>;

/**
 * Whether two findings name the same file and summary. One that names no file
 * also needs the id, since its summary does not say which defect it is.
 */
export const isSameContent = (one: Named, other: Named): boolean =>
  one.file === other.file &&
  one.summary === other.summary &&
  (one.file !== '' || one.id === other.id);

const severityRank = ({finding}: Acceptance): number =>
  severities.indexOf(finding.severity);

const distinctLines = (accepts: readonly Acceptance[]): number[] => [
  ...new Set(accepts.map(({finding}) => finding.line ?? 0)),
];

const defectOf = (
  first: Acceptance,
  accepts: readonly Acceptance[]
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
        [defectOf(accept, same)]
      : [];
  });

// A contradiction's quoted text settles nothing, but still says which row it is
// about: without it a later fix never ends the row.
const isSameQuoteIn = (
  accepts: readonly Acceptance[],
  {file, summary}: Finding
): boolean =>
  file !== '' &&
  accepts.some(
    ({finding}) =>
      finding.file === file && isSameProseQuote(finding.summary, summary)
  );

/**
 * The findings on `defect`. The same content, or a contradiction quoting the
 * same text in the same file, counts at any severity; an echoed key, or another
 * prose finding's quoted text, counts only as the driver settles by it, since a
 * review can echo a key on another defect.
 */
export const findingsOn = (
  {accept, accepts}: AcceptedDefect,
  findings: readonly Finding[]
): Finding[] =>
  findings.filter(
    (finding) =>
      isSameContent(accept.finding, finding) ||
      isAcceptedFinding(accepts, finding) ||
      (readProseSummary(finding.summary)?.criterion === 'consistent' &&
        isSameQuoteIn(accepts, finding))
  );

/**
 * The findings that end `defect`'s row when one is fixed, disputed or listed
 * elsewhere: those on it, or none when a finding cannot be tied to one of its
 * lines.
 */
export const findingsEnding = (
  defect: AcceptedDefect,
  findings: readonly Finding[]
): Finding[] => (defect.count > 1 ? [] : findingsOn(defect, findings));
