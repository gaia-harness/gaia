/**
 * The PR reviewer's report file: a JSON array of findings. A reviewer told its
 * time limit writes it first with an entry that says it is unfinished, and
 * takes that entry out last, so a report cut off is never read as a whole one.
 */
import type {CallResult} from './model.js';
import {isRecord, parseArray} from './step-helpers.js';

export type PrReviewReport = {
  findings: readonly unknown[];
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

const isUnfinishedEntry = (
  entry: unknown
): entry is {read?: unknown; unfinished: true} =>
  isRecord(entry) && entry.unfinished === true;

/** Reads what a reviewer call left in its report file. */
export const readReport = (
  text: string,
  {
    isRetried = false,
    isTimedOut = false,
  }: Pick<CallResult, 'isRetried' | 'isTimedOut'>
): PrReviewReport => {
  const entries = parseArray(text);
  const unfinished = entries?.find((entry) => isUnfinishedEntry(entry));
  const read = Array.isArray(unfinished?.read) ? unfinished.read : [];

  return {
    findings: (entries ?? []).filter((entry) => !isUnfinishedEntry(entry)),
    isReadable: entries !== undefined,
    isRetried,
    isTimedOut,
    isUnfinished: unfinished !== undefined,
    read: read.filter((file): file is string => typeof file === 'string'),
    text,
  };
};

/** Whether the review finished: only then does an empty report mean it found nothing. */
export const isUsable = ({
  isReadable,
  isTimedOut,
  isUnfinished,
}: PrReviewReport): boolean => isReadable && !isTimedOut && !isUnfinished;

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
  const ending =
    isTimedOut ? 'was stopped before it finished' : 'ended before it finished';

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
