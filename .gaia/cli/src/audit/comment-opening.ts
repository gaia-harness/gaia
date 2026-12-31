/**
 * The summary's frame: the verdict heading, the sentence under it built
 * from counts with no model call, the one line on sources the audit did not
 * use, and the closing cost line.
 */
import {severityOf} from '../residue/left-row.js';
import {standingUnfixed, unfixedOutcomes} from './comment-attention.js';
import {
  asSentenceEnd,
  capitalized,
  defuseMarkup,
  duration,
  listAnd,
  money,
  plural,
  totalCost,
} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import {blockingBreaks} from './leftover-settle.js';
import {isStandingSecurity} from './security-record.js';
import type {Finding} from './state.js';
import {isCriticalOrMajor, severities} from './state.js';

const VERDICT_DOTS = {
  clean: '🟢',
  interrupted: '🟡',
  parked: '🔴',
} as const satisfies Record<AuditSummary['verdict'], string>;

/** The heading: the verdict alone, after its dot. */
export const verdictHeading = (summary: AuditSummary): string =>
  `## ${VERDICT_DOTS[summary.verdict]} GAIA Audit: ${capitalized(summary.verdict)}`;

const costText = (summary: AuditSummary): string =>
  `${summary.pricedCalls.some((call) => call.isMinimum) ? 'at least ' : ''}${money(totalCost(summary))}`;

/** The line that closes the summary, as `## Cost` closes a pull request body. */
export const costLines = (summary: AuditSummary): string[] => [
  '---',
  '',
  `Cost and time: ${costText(summary)}, ${duration(summary.wallSeconds)}`,
];

/** Ends the sentence under the heading when nothing is left, not even a note. */
export const NO_RESIDUALS = 'No residuals: nothing found was left unfixed.';

// Each severity `words` holds and how often, most severe first.
const severityCounts = (
  words: readonly string[]
): {count: number; word: string}[] =>
  severities
    .map((word) => ({
      count: words.filter((each) => each === word).length,
      word,
    }))
    .filter(({count}) => count > 0);

// How the residuals split by severity: `a Major` for one, `both Minor` or
// `all Minor` when they share one, else the Critical and Major counts.
const severityClause = (
  rowSeverities: readonly (string | undefined)[]
): string => {
  const words = rowSeverities.map(severityOf);
  const [only] = words;

  if (words.length === 1) return `a ${only ?? 'Minor'}`;

  if (words.every((word) => word === only)) {
    return `${words.length === 2 ? 'both' : 'all'} ${only ?? 'Minor'}`;
  }

  const counts = severityCounts(words).filter(({word}) => word !== 'Minor');

  return counts
    .map(({count, word}, index) =>
      index === 0 ? `${count} of them ${word}` : `${count} ${word}`
    )
    .join(' and ');
};

/** What the residuals list holds: each row's severity, and whether a finding it does not list is left, in the description or a security one. */
export type ResidualCounts = {
  hasDescriptionLeft: boolean;
  hasSecurityLeft: boolean;
  severities: (string | undefined)[];
};

// A note is found and left unfixed, but it is no residual.
const residualsClause = (
  {noteFindings = []}: AuditSummary,
  {
    hasDescriptionLeft,
    hasSecurityLeft,
    severities: rowSeverities,
  }: ResidualCounts
): string => {
  if (rowSeverities.length === 0) {
    if (hasDescriptionLeft || hasSecurityLeft) return '';

    return noteFindings.length === 0 ? NO_RESIDUALS : 'No residuals.';
  }

  const remain = rowSeverities.length === 1 ? 'remains' : 'remain';

  return `${plural(rowSeverities.length, 'residual')} ${remain}, ${severityClause(rowSeverities)}.`;
};

const fixedCount = (summary: AuditSummary): number =>
  summary.findings.filter(({outcome}) => outcome === 'fixed').length;

const fixedSentence = (count: number): string =>
  count === 0 ?
    'The audit fixed no problem.'
  : `The audit fixed ${plural(count, 'problem')}.`;

// A settled run read no code, so it says that in place of what it fixed.
const workSentence = ({tier}: AuditSummary, fixed: number): string =>
  tier?.tier === 'settled' ?
    `The changes since the clean audit of ${tier.ancestor.slice(0, 9)} needed no new review.`
  : fixedSentence(fixed);

// `1 Major problem blocks`, `2 Major problems block`, or the count with the
// split after it when the severities differ. A security finding counts in
// the total and shows no severity.
const blockingSentence = (blocking: readonly Finding[]): string => {
  const visible = blocking.filter((finding) => !finding.isSecurity);
  const words = visible.map(({severity}) => severityOf(severity));
  const [only] = words;
  const isOneSeverity =
    words.length === blocking.length &&
    words.every((word) => word === only) &&
    only !== undefined;
  const noun = blocking.length === 1 ? 'problem blocks' : 'problems block';

  if (isOneSeverity) return `${blocking.length} ${only} ${noun} the merge.`;

  const parts = [
    ...severityCounts(words).map(({count, word}) => `${count} ${word}`),
    ...(visible.length === blocking.length ?
      []
    : [plural(blocking.length - visible.length, 'security finding')]),
  ];

  return `${blocking.length} ${noun} the merge: ${listAnd(parts)}.`;
};

const asSentence = (text: string): string =>
  capitalized(asSentenceEnd(defuseMarkup(text.replaceAll(/\s+/g, ' '))));

// The reason the run stopped, as a sentence.
const reasonSentence = ({reason}: AuditSummary): string => asSentence(reason);

// Whether the summary may say nothing it found blocks the merge: the park's
// own reason does not, the review ran, and no Critical, Major or security finding is
// left, a residual included.
const isNothingSeriousLeft = (
  summary: AuditSummary,
  {hasSecurityLeft, severities: rowSeverities}: ResidualCounts
): boolean =>
  summary.isUnfinishedOnly === true &&
  summary.reviewedHead !== undefined &&
  !hasSecurityLeft &&
  blockingBreaks(summary.findings, summary).length === 0 &&
  rowSeverities.every((severity) => severityOf(severity) === 'Minor') &&
  ![...summary.findings, ...standingUnfixed(summary)].some(
    (finding) =>
      isStandingSecurity(finding) ||
      finding.discardedTestTargets !== undefined ||
      (isCriticalOrMajor(finding) && unfixedOutcomes.has(finding.outcome))
  );

/**
 * What a park's reason adds to the rows of blocking findings, in four cases:
 * the judge parked one, the merge base has no judge prompt, the judge directed
 * a different repair, or the head moved. A directed repair describes the
 * finding, so with a security one only the note on a moved head is said. A HEAD
 * the run did not leave is always said.
 */
export const reasonBesideRows = (summary: AuditSummary): string[] => {
  const {
    isHeadMoved,
    isReasonShown,
    movedHeadNote,
    stoppingFindings,
    unpushedBranch,
  } = summary;
  const directed = stoppingFindings.filter(
    ({isJudgeDirected}) => isJudgeDirected === true
  );
  const note = movedHeadNote === undefined ? [] : [asSentence(movedHeadNote)];

  if (isReasonShown !== true && directed.some(({isSecurity}) => isSecurity)) {
    return note;
  }

  return (
    isReasonShown === true || isHeadMoved === true || directed.length > 0 ?
      [reasonSentence(summary)]
    : unpushedBranch === undefined ? []
    : note
  );
};

// A moved head leaves no finding to accept, so there is nothing to ask.
const sessionSentence = ({isHeadMoved}: AuditSummary): string =>
  isHeadMoved === true ?
    'The session that ran the audit offers to run it again.'
  : 'The session that ran the audit asks what to do next.';

/**
 * The sentence under the heading. A person in the session that ran a parked
 * audit is told the session asks, or offers a rerun when there is no finding
 * to accept. An unattended park's steps are in its park comment, or in the
 * summary when the park comment is not posted.
 */
export const openingSentence = (
  summary: AuditSummary,
  counts: ResidualCounts
): string => {
  if (summary.verdict === 'interrupted') {
    return [
      'The audit was interrupted before it finished, so there is no verdict.',
      ...(summary.reason.trim() === '' ? [] : [reasonSentence(summary)]),
    ].join(' ');
  }

  const fixed = fixedCount(summary);

  if (summary.verdict === 'clean') {
    return [workSentence(summary, fixed), residualsClause(summary, counts)]
      .filter((part) => part !== '')
      .join(' ');
  }

  const blocking = summary.stoppingFindings;
  const isAttended = !summary.isUnattended;

  if (blocking.length === 0) {
    return [
      reasonSentence(summary),
      ...(isNothingSeriousLeft(summary, counts) ?
        ['It found no problem that blocks the merge.']
      : []),
      ...(isAttended ?
        ['The session that ran the audit offers to run it again.']
      : []),
    ].join(' ');
  }

  const could = blocking.length === 1 ? 'this one' : 'these';

  return [
    blockingSentence(blocking),
    fixed === 0 ?
      `The audit could not fix ${blocking.length === 1 ? 'it' : 'them'}.`
    : `The audit fixed ${plural(fixed, 'problem')} and could not fix ${could}.`,
    ...reasonBesideRows(summary),
    ...(isAttended ? [sessionSentence(summary)] : []),
  ].join(' ');
};

const isOne = (list: readonly unknown[]): boolean => list.length === 1;

const issueList = (numbers: readonly (number | string)[]): string =>
  `${numbers.length === 1 ? 'Issue' : 'Issues'} ${listAnd(numbers.map(String))}`;

/**
 * The one line on what the audit did not use: closing issues read as context
 * only, closing references it could not read, and captured prompts cut to fit
 * its input. Undefined when it used everything.
 */
export const exceptionLine = (summary: AuditSummary): string | undefined => {
  const {sources} = summary;

  if (sources === undefined) return undefined;

  const contextOnly = sources.contextOnlyIssues ?? [];
  const leftOut = sources.leftOutIssues ?? [];
  const sentences = [
    ...(contextOnly.length === 0 ?
      []
    : [
        `${issueList(contextOnly)} ${isOne(contextOnly) ? 'was not used as a requirement: its author' : 'were not used as requirements: their authors'} cannot write to this repository, or the audit could not check that.`,
      ]),
    ...(leftOut.length === 0 ?
      []
    : [
        `${issueList(leftOut)} ${isOne(leftOut) ? 'was' : 'were'} not read: outside this repository, or the audit could not read ${isOne(leftOut) ? 'it' : 'them'}.`,
      ]),
    ...(sources.droppedRows === 0 ?
      []
    : [
        `The ${plural(sources.droppedRows, 'oldest captured prompt')} ${sources.droppedRows === 1 ? 'was' : 'were'} left out to fit the audit's input limit.`,
      ]),
  ];

  return sentences.length === 0 ? undefined : defuseMarkup(sentences.join(' '));
};
