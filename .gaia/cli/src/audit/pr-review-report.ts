/**
 * The PR reviewer's report file: a JSON array of findings. A reviewer told its
 * time limit writes it first with an entry that says it is unfinished, and
 * takes that entry out last, so a report cut off is never read as a whole one.
 */
import type {CallResult} from './model.js';
import {summaryOf} from './review.js';
import {isRecord, parseArray} from './step-helpers.js';

export type PrReviewReport = {
  findings: readonly unknown[];
  /** Whether the call that left it failed: it died or ended in an error. */
  isFailed: boolean;
  /** Whether the file held an array at all. */
  isReadable: boolean;
  /** See `CallResult`. */
  isRetried: boolean;
  isTimedOut: boolean;
  /** Whether the report still says so itself. */
  isUnfinished: boolean;
  /** The files the reviewer said it had read. */
  read: readonly string[];
  /** The file as written. */
  text: string;
};

// `false` too: a reviewer may close its report by changing the entry instead of
// taking it out. A finding that carries the key stays a finding.
const isMarker = (
  entry: unknown
): entry is {read?: unknown; unfinished: unknown} =>
  isRecord(entry) &&
  entry.unfinished !== undefined &&
  entry.summary === undefined;

// A finding that states nothing is compared whole: its place alone does not say
// which defect it is.
const placeAndSummary = (finding: unknown): string =>
  isRecord(finding) && summaryOf(finding) !== '' ?
    JSON.stringify([finding.file, finding.line, summaryOf(finding)])
  : JSON.stringify(finding);

/**
 * `findings`, then those of `earlier` that repeat none of them: the same file,
 * line and `summaryOf`, or the same entry when it states nothing.
 */
export const withEarlier = (
  findings: readonly unknown[],
  earlier: readonly unknown[]
): readonly unknown[] => {
  const held = new Set(findings.map((finding) => placeAndSummary(finding)));

  return [
    ...findings,
    ...earlier.filter((finding) => !held.has(placeAndSummary(finding))),
  ];
};

/** Reads what a reviewer call left in its report file. */
export const readReport = (
  text: string,
  {
    isOk = true,
    isRetried = false,
    isTimedOut = false,
  }: Partial<Pick<CallResult, 'isOk' | 'isRetried' | 'isTimedOut'>>
): PrReviewReport => {
  const entries = parseArray(text);
  const marker = entries?.find((entry) => isMarker(entry));
  const read = Array.isArray(marker?.read) ? marker.read : [];

  return {
    findings: (entries ?? []).filter((entry) => !isMarker(entry)),
    isFailed: !isOk,
    isReadable: entries !== undefined,
    isRetried,
    isTimedOut,
    isUnfinished: (entries ?? []).some(
      (entry) =>
        isRecord(entry) &&
        entry.unfinished !== undefined &&
        entry.unfinished !== false
    ),
    read: read.filter((file): file is string => typeof file === 'string'),
    text,
  };
};

/** Whether the review finished: only then does an empty report mean it found nothing. */
export const isUsable = ({
  isFailed,
  isReadable,
  isTimedOut,
  isUnfinished,
}: PrReviewReport): boolean =>
  isReadable && !isFailed && !isTimedOut && !isUnfinished;

/** Why the audit stops on a review whose last report is not usable. */
export const stopReason = ({
  isReadable,
  isTimedOut,
}: PrReviewReport): string => {
  if (isTimedOut) return 'the PR review ran out of time';

  return isReadable ?
      'the PR reviewer did not finish its report'
    : 'the PR reviewer left no findings array after a retry';
};

/** What the second reviewer is told about the first one, in its prompt. */
export const restartLines = (
  {isReadable, isTimedOut, read}: PrReviewReport,
  file: string
): string[] => {
  // One flag covers both limits: the deadline and the silence limit.
  const ending =
    isTimedOut ?
      'ran out of its time limit or went silent, and was stopped before it finished'
    : 'ended before it finished';

  if (!isReadable) {
    return [`An earlier call of this review ${ending} and left no report.`];
  }

  return [
    `An earlier call of this review ${ending}. Its report so far is ${file}: start your own report from it, check each finding it holds, and drop one only when you can show it is wrong.`,
    ...(read.length === 0 ?
      []
    : [
        `It had already read these files, so read the others first: ${read.join(', ')}`,
      ]),
  ];
};
