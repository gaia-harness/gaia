/**
 * The audit's leftovers block: a span in the audit's summary comment holding
 * one keyed entry per leftover, under the same accepted-residuals heading and
 * `gaia-debt-key` grammar the PR-body reader parses. The audit driver writes
 * it; the residue tally appends it to the body it attributes, so a PR audited
 * by the driver and a PR whose body carries the old headings read the same.
 */
import {
  asSentenceEnd,
  defuseMarkup,
  firstSentence,
} from '../audit/comment-format.js';
import {
  CANON_ACCEPT,
  FOLDED_DETAIL_CLOSE,
  FOLDED_DETAIL_OPEN,
} from './attribution.js';

/** The first line of the summary comment; the driver finds it by this. */
export const SUMMARY_MARKER = '<!-- gaia-audit-summary -->';

/**
 * Authors who can write to the repository; a stranger's comment is not read.
 * The codify tally imports it too.
 */
export const TRUSTED_AUTHOR_ASSOCIATIONS: ReadonlySet<string> = new Set([
  'COLLABORATOR',
  'MEMBER',
  'OWNER',
]);

const LEFTOVERS_START = '<!-- gaia-audit-leftovers:start -->';

const LEFTOVERS_END = '<!-- gaia-audit-leftovers:end -->';

export type LeftoverEntry = {
  class: string;
  line: number;
  path: string;
  /** What a requirement would have to say to settle it, when none does. */
  question?: string;
  /** The finding's severity, when a review raised it. */
  severity?: string;
  summary: string;
};

export type PrComment = {
  authorAssociation?: null | string;
  body?: null | string;
};

/** Brackets the full loop's Deferred section, which the residue tally reads too. */
export const DEFERRED_START = '<!-- gaia-audit-deferred:start -->';

export const DEFERRED_END = '<!-- gaia-audit-deferred:end -->';

/**
 * The inner text of the span between `start` and `end` in every audit summary
 * comment that carries one, joined. Only a comment that opens with the summary
 * marker and comes from a repository writer counts: anyone can comment on a
 * pull request, and a span in their comment must not read as the audit's own
 * record.
 */
const extractSpan = (
  comments: readonly PrComment[],
  start: string,
  end: string
): string =>
  comments
    .flatMap(({authorAssociation, body}) => {
      const text = body ?? '';

      if (
        !text.startsWith(SUMMARY_MARKER) ||
        !TRUSTED_AUTHOR_ASSOCIATIONS.has(authorAssociation ?? '')
      )
        return [];

      // The last marker: the audit writes its spans after every section that
      // renders model-written text, which could quote one.
      const from = text.lastIndexOf(start);
      const to = text.indexOf(end, from);

      return from === -1 || to === -1 ?
          []
        : [text.slice(from + start.length, to).trim()];
    })
    .join('\n\n');

/** The leftovers span's inner text in every audit summary comment, joined. */
export const extractLeftovers = (comments: readonly PrComment[]): string =>
  extractSpan(comments, LEFTOVERS_START, LEFTOVERS_END);

/**
 * The text the residue tally attributes: the body, then any deferred findings
 * under their own heading, then any leftovers.
 */
export const residueText = (
  body: string,
  comments: readonly PrComment[] | undefined
): string => {
  const spans = [
    extractSpan(comments ?? [], DEFERRED_START, DEFERRED_END),
    extractLeftovers(comments ?? []),
  ].filter((span) => span !== '');

  return spans.length === 0 ? body : `${body}\n\n${spans.join('\n\n')}\n`;
};

// A summary is one line: a newline would end the list item and drop the rest
// of the entry out of the unit the reader collects.
const oneLine = (text: string): string =>
  defuseMarkup(text.replaceAll(/\s+/g, ' ')).trim();

/**
 * A finding as list lines: `head`, the summary's first sentence and `tail`.
 * With `isFolded`, the whole summary folds in below the row, where the residue
 * reader takes its failure mode from, so every row reads back the same way.
 * Every text argument arrives already on one line.
 */
export const leadRowLines = ({
  head,
  isFolded,
  summary,
  tail,
}: {
  head: string;
  isFolded: boolean;
  summary: string;
  tail: string;
}): string[] => {
  const lead = firstSentence(summary);
  // A summary with no sentence end would run into the tail.
  const sentence = /[!.?…]$/.test(lead) || lead === '' ? lead : `${lead}.`;
  const separator = sentence === '' ? '' : ' ';
  const row = `${head}${separator}${sentence}${tail}`;

  return isFolded ?
      [
        row,
        `  ${FOLDED_DETAIL_OPEN}`,
        '',
        `  ${summary}`,
        '',
        `  ${FOLDED_DETAIL_CLOSE}`,
      ]
    : [row];
};

/** The row tail for a finding a requirement question left unsettled: the whole question, already on one line. */
export const unsettledTail = (question: string | undefined): string =>
  question === undefined ? '' : ` Unsettled: ${asSentenceEnd(question)}`;

/** The whole span, entries keyed for the residue reader. */
export const renderLeftovers = (entries: readonly LeftoverEntry[]): string => {
  const items = entries.flatMap((entry) => {
    // An entry no review graded (the prose check, the test value check) shows
    // no severity rather than an invented one; its class stays in the key.
    const severity =
      entry.severity === undefined ? '' : `**${oneLine(entry.severity)}** `;
    const question =
      entry.question === undefined ? undefined : oneLine(entry.question);

    return leadRowLines({
      head: `- ${severity}\`${oneLine(entry.path)}:${entry.line}\``,
      isFolded: true,
      summary: oneLine(entry.summary),
      tail: `${unsettledTail(question)} <!-- gaia-debt-key: v1 class=${oneLine(entry.class)} path=${oneLine(entry.path)} line=${entry.line} -->`,
    });
  });

  // With no entry the span stays, holding nothing a reader sees.
  return [
    LEFTOVERS_START,
    ...(items.length === 0 ? [] : [CANON_ACCEPT, '', ...items]),
    LEFTOVERS_END,
  ].join('\n');
};
