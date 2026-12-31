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
import type {FindingThread} from './finding-threads-store.js';
import type {Finding, Leftover} from './state.js';

/**
 * How every line comment and reply of the audit opens, and its review until the
 * summary replaces the body, which tells them from a person's.
 */
export const THREAD_MARKER = '<!-- gaia-audit-thread';

/** The marker as a reply and the review that holds it carry it. */
export const PLAIN_MARKER = `${THREAD_MARKER} -->`;

// What a reply said, as the review holding it counts it.
const OUTCOME_WORDS = {
  accepted: 'accepted',
  disputed: 'not changed',
  fixed: 'fixed',
  found: 'unchanged',
  gone: 'no longer raised',
  left: 'left in the code',
  'raised-again': 'raised again',
  refuted: 'not changed',
} satisfies Record<FindingThread['said'], string>;

/**
 * The body of the review that holds a batch of replies: the marker, then one
 * line GitHub shows, so the review is not an empty box. `said` holds what each
 * reply that landed said.
 */
export const repliesBody = (said: readonly FindingThread['said'][]): string => {
  const counts = new Map<string, number>();

  for (const statement of said) {
    const word = OUTCOME_WORDS[statement];

    counts.set(word, (counts.get(word) ?? 0) + 1);
  }

  const tally = [...counts].map(([word, count]) => `${count} ${word}`);
  const noun = said.length === 1 ? 'finding' : 'findings';

  return `${PLAIN_MARKER}\nReplied to ${said.length} ${noun}: ${tally.join(', ')}.`;
};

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
 * shows the code. The summary's row holds everything else of the finding.
 */
export const findingText = ({
  severity,
  summary,
}: Pick<Finding, 'severity' | 'summary'>): string =>
  `${rowSeverity(severity)} · ${listText(shortProblem(splitFix(summary).problem))}`;

const fixedText = (commit: string): string => `Fixed in ${commit}.`;

const ALREADY_REPAIRED_TEXT = 'Already repaired in the code this audit read.';

/** What is said of a fixed finding, or undefined when nothing recorded what fixed it. */
export const fixedFindingText = ({
  fixCommit,
  isAlreadyRepaired,
}: Pick<Finding, 'fixCommit' | 'isAlreadyRepaired'>): string | undefined => {
  if (fixCommit !== undefined) return fixedText(fixCommit);

  return isAlreadyRepaired === true ? ALREADY_REPAIRED_TEXT : undefined;
};

export const FIXED_EARLIER_TEXT = 'Fixed in an earlier run of the audit.';

export const declinedText = (finding: Finding): string =>
  `Not changed. ${refutationNote(finding)}`;

export const acceptedText = ({reason}: Pick<Acceptance, 'reason'>): string =>
  `Accepted as by design: ${asSentenceEnd(listText(reason))}`;

/** `isReworded`: the audit now states the problem in other words, so its first sentence is given. */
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
