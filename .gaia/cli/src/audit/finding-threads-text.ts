/**
 * What the audit writes on a finding's review thread. Each text opens with the
 * hidden marker, first because a code fence left open in model-written text
 * would swallow a later one.
 */
import {rowSeverity, shortProblem, splitFix} from '../residue/left-row.js';
import type {Acceptance} from './accept.js';
import {deferralTag} from './comment-deferred.js';
import {refutationNote} from './comment-finding-row.js';
import {asSentenceEnd, isLeftoverOf, listText} from './comment-format.js';
import {unsettledQuestion} from './finding-notes.js';
import type {Finding, Leftover} from './state.js';

/**
 * How every line comment and reply of the audit opens, and its review until the
 * summary replaces the body, which tells them from a person's.
 */
export const THREAD_MARKER = '<!-- gaia-audit-thread';

/** The marker as a reply and the review that holds it carry it. */
export const PLAIN_MARKER = `${THREAD_MARKER} -->`;

const KEYED_MARKER = /^<!-- gaia-audit-thread key=(\w+) -->/;

export const keyedMarker = (key: string): string =>
  `${THREAD_MARKER} key=${key} -->`;

/** How the body of a run's review opens until its summary replaces it. */
export const RUN_MARKER = `${THREAD_MARKER} run=`;

export const runMarker = (run: string): string => `${RUN_MARKER}${run} -->`;

/** The key a thread's opening comment hides; undefined on any other comment. */
export const markerKey = (body: string): string | undefined =>
  KEYED_MARKER.exec(body)?.[1];

/**
 * A thread's opening comment, less its marker: what is wrong, on the line that
 * shows the code. The summary's row holds the finding's impact, requirement and
 * suggested fix.
 */
export const findingText = ({
  severity,
  summary,
}: Pick<Finding, 'severity' | 'summary'>): string =>
  `${rowSeverity(severity)} · ${listText(shortProblem(splitFix(summary).problem))}`;

export const fixedText = (commit: string): string => `Fixed in ${commit}.`;

export const FIXED_EARLIER_TEXT = 'Fixed in an earlier run of the audit.';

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
    ...(isReworded ? [findingText(finding)] : []),
  ].join('\n\n');

export const GONE_TEXT = 'The audit no longer raises this as a finding to fix.';

/**
 * Why a finding is still in the code, by the tag and the question the summary's
 * row gives it: `leftovers` are the ones the summary published.
 */
export const leftText = (
  finding: Finding,
  leftovers: readonly Leftover[]
): string => {
  const row = leftovers.find((leftover) => isLeftoverOf(leftover, finding));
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
