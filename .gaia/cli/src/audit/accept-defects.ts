/**
 * Which defect an accept stands for, when several share a file and a summary.
 *
 * On one head, accepts at different lines are different defects, and a finding
 * takes the nearest. Across heads the same file and summary is one defect
 * wherever its line is, since the driver settles a finding by them and never
 * reads the line (`matchingAccept`). Known limit: two defects accepted on two
 * heads under word-for-word one summary read as one whose line moved, because
 * the accepts record nothing that tells the two apart. They share a row naming
 * every accepted line, and fixing either drops it.
 */
import {isAcceptedFinding} from './accept.js';
import type {Acceptance} from './accept.js';
import type {Finding} from './state.js';
import {severities} from './state.js';

type Named = Pick<Finding, 'file' | 'id' | 'line' | 'summary'>;

// No line reads as 0, as `rowLocation` shows it.
const lineOf = ({line}: Pick<Named, 'line'>): number => line ?? 0;

// A finding that names no file also needs the id, since its summary does not
// say which defect it is.
const isSameContent = (one: Named, other: Named): boolean =>
  one.file === other.file &&
  one.summary === other.summary &&
  (one.file !== '' || one.id === other.id);

/**
 * The one of `lines` that `line` names: itself, the only one, or else the
 * nearest; undefined when `line` is 0 and there are several to choose from.
 */
const nearestLine = (
  lines: readonly number[],
  line: number
): number | undefined => {
  if (lines.includes(line)) return line;

  if (lines.length === 1) return lines[0];

  if (line === 0) return undefined;

  return lines
    .filter((candidate) => candidate !== 0)
    .toSorted((one, other) => Math.abs(one - line) - Math.abs(other - line))[0];
};

const distinctLines = (accepts: readonly Acceptance[]): number[] => [
  ...new Set(accepts.map(({finding}) => lineOf(finding))),
];

const linesOn = (
  accepts: readonly Acceptance[],
  head: string | undefined
): number[] => distinctLines(accepts.filter((accept) => accept.head === head));

/**
 * Whether `finding` is the defect `accept` names, among all the `accepts` that
 * settle. The same content counts at any severity; an echoed key counts only
 * as the driver settles by it, since a review can echo a key on another defect.
 */
export const isAcceptedDefect = (
  accepts: readonly Acceptance[],
  accept: Acceptance,
  finding: Finding
): boolean => {
  const siblings = accepts.filter((other) =>
    isSameContent(other.finding, accept.finding)
  );

  return (
    (isSameContent(accept.finding, finding) ||
      isAcceptedFinding(siblings, finding)) &&
    nearestLine(linesOn(siblings, accept.head), lineOf(finding)) ===
      lineOf(accept.finding)
  );
};

/** One accepted defect: its most severe accept and every line it was accepted at. */
export type AcceptedDefect = {accept: Acceptance; lines: number[]};

const severityRank = ({finding}: Acceptance): number =>
  severities.indexOf(finding.severity);

// The defects among accepts of one content: the lines of the head that holds
// the most, each joined by the other heads' nearest accepts.
const defectsOf = (accepts: readonly Acceptance[]): AcceptedDefect[] => {
  const [anchors = []] = [...new Set(accepts.map(({head}) => head))]
    .map((head) => linesOn(accepts, head))
    .toSorted((one, other) => other.length - one.length);

  return anchors.flatMap((anchor, index) => {
    // An accept with no line joins the first defect, so it is never dropped.
    const members = accepts
      .filter(({finding}) => {
        const line = nearestLine(anchors, lineOf(finding));

        return line === undefined ? index === 0 : line === anchor;
      })
      .toSorted((one, other) => severityRank(one) - severityRank(other));
    const [accept] = members;

    return accept === undefined ?
        []
      : [
          {
            accept,
            lines: distinctLines(members).toSorted((one, other) => one - other),
          },
        ];
  });
};

/** The defects `accepts` stand for, in the order their content first appears. */
export const acceptedDefects = (
  accepts: readonly Acceptance[]
): AcceptedDefect[] => {
  const contents: Acceptance[][] = [];

  for (const accept of accepts) {
    const same = contents.find(
      ([first]) =>
        first !== undefined && isSameContent(first.finding, accept.finding)
    );

    if (same === undefined) contents.push([accept]);
    else same.push(accept);
  }

  return contents.flatMap(defectsOf);
};
