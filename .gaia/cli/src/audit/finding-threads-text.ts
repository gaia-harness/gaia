/**
 * What the audit writes on a finding's review thread. Each text opens with the
 * hidden marker, first because a code fence left open in model-written text
 * would swallow a later one.
 */
import {rowSeverity, splitFix} from '../residue/left-row.js';
import type {Acceptance} from './accept.js';
import {deferralTag} from './comment-deferred.js';
import {refutationNote} from './comment-finding-row.js';
import {asSentenceEnd, listText, plural} from './comment-format.js';
import {unsettledQuestion} from './finding-notes.js';
import type {Finding, Leftover} from './state.js';

/**
 * How every review, comment and reply of the audit opens, which tells it from a
 * person's.
 */
export const THREAD_MARKER = '<!-- gaia-audit-thread';

/** The marker as a reply or a review body carries it. */
export const PLAIN_MARKER = `${THREAD_MARKER} -->`;

const KEYED_MARKER = /^<!-- gaia-audit-thread key=(\w+) -->/;

export const keyedMarker = (key: string): string =>
  `${THREAD_MARKER} key=${key} -->`;

/** The key a thread's opening comment hides; undefined on any other comment. */
export const markerKey = (body: string): string | undefined =>
  KEYED_MARKER.exec(body)?.[1];

const statedText = ({
  severity,
  summary,
}: Pick<Finding, 'severity' | 'summary'>): string =>
  `${rowSeverity(severity)} · ${listText(splitFix(summary).problem)}`;

/** A thread's opening comment, less its marker. */
export const findingText = (finding: Finding): string => {
  const {fix} = splitFix(finding.summary);
  const impact = listText(finding.failureScenario);

  return [
    statedText(finding),
    ...(impact === '' ? [] : [`**Impact:** ${impact}`]),
    ...(fix === undefined ? [] : [`**Suggested fix:** ${listText(fix)}`]),
  ].join('\n\n');
};

/** The body of the review that opens `count` threads, less its marker; the run's first names the `models` that found them. */
export const reviewText = ({
  count,
  isFirst,
  models,
}: {
  count: number;
  isFirst: boolean;
  models: readonly string[];
}): string => {
  const found = `${isFirst ? '' : 'another '}${plural(count, 'finding')}`;
  const by =
    isFirst && models.length > 0 ? ` with ${models.join(' and ')}` : '';

  return `**The GAIA audit is still running.** It found ${found} on lines of this pull request${by} and now goes on to fix what it can. It answers each thread as it settles the finding. The verdict comes in its summary comment.`;
};

export const fixedText = (commit: string): string => `Fixed in ${commit}.`;

export const declinedText = (finding: Finding): string =>
  `Not changed. ${refutationNote(finding)}`;

export const acceptedText = ({reason}: Pick<Acceptance, 'reason'>): string =>
  `Accepted as by design: ${asSentenceEnd(listText(reason))}`;

/** `isReworded`: the audit now states the problem in other words, so they are given. */
export const raisedAgainText = (
  finding: Finding,
  isReworded: boolean
): string =>
  [
    'The audit raised this again.',
    ...(isReworded ? [statedText(finding)] : []),
  ].join('\n\n');

export const GONE_TEXT = 'The audit no longer finds this.';

/**
 * Why a finding is still in the code, by the tag and the question the summary
 * comment's row gives it: `leftovers` are the ones the summary published.
 */
export const leftText = (
  finding: Finding,
  leftovers: readonly Leftover[]
): string => {
  const row = leftovers.find(
    ({line, path, summary}) =>
      path === finding.file &&
      line === (finding.line ?? 0) &&
      summary === finding.summary
  );
  const question = unsettledQuestion(finding);
  const reasons =
    finding.outcome === 'deferred' ?
      [deferralTag(finding), finding.deferral?.reason]
    : [row?.tag, question === undefined ? undefined : `Unsettled: ${question}`];

  return [
    'Left in the code.',
    ...reasons
      .map((reason) => listText(reason ?? ''))
      .filter((reason) => reason !== '')
      .map(asSentenceEnd),
  ].join(' ');
};
