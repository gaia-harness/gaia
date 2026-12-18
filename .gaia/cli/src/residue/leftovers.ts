/**
 * The audit's leftovers block: a span in the audit's summary comment holding
 * one keyed entry per leftover, in the `gaia-debt-key` grammar the PR-body
 * reader parses. The audit driver writes it; the residue tally appends it to
 * the body it attributes under the residuals heading, so a PR audited
 * by the driver and a PR whose body carries the old headings read the same.
 */
import {
  asSentenceEnd,
  codeSpan,
  defuseMarkup,
  firstSentence,
} from '../audit/comment-format.js';
import {isTriagedTag, REASON_TAGS} from '../audit/reason-tags.js';
import type {ReasonTag} from '../audit/reason-tags.js';
import {
  CANON_DEFER,
  CANON_RESIDUALS,
  FOLDED_DETAIL_CLOSE,
  FOLDED_DETAIL_OPEN,
  ROW_DETAIL_OPEN,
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
  /** When it bites: the review's failure scenario, when it gave one. */
  impact?: string;
  line: number;
  path: string;
  /** What a requirement would have to say to settle it, when none does. */
  question?: string;
  /** The finding's severity, when a review raised it. */
  severity?: string;
  summary: string;
  /** Why it is still in the code; an entry no review raised needs another run. */
  tag?: ReasonTag;
  /** The test a test-value row is about: with `path`, what identifies the row. */
  test?: {fullName: string; signal: string};
};

export type PrComment = {
  authorAssociation?: null | string;
  body?: null | string;
};

/** Brackets the full loop's Deferred section, which the residue tally reads too. */
export const DEFERRED_START = '<!-- gaia-audit-deferred:start -->';

export const DEFERRED_END = '<!-- gaia-audit-deferred:end -->';

// A span written before the comment showed one list opens with its own
// heading; a later one holds rows only, so the reader supplies the heading.
const SPAN_HEADING = /^#{1,6}\s/;

/**
 * The inner text of the span between `start` and `end` in every audit summary
 * comment that carries one, each under `heading` unless it opens with its own,
 * joined. Only a comment that opens with the summary marker and comes from a
 * repository writer counts: anyone can comment on a pull request, and a span
 * in their comment must not read as the audit's own record.
 */
const extractSpan = (
  comments: readonly PrComment[],
  {end, heading, start}: {end: string; heading: string; start: string}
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

      const inner =
        from === -1 || to === -1 ?
          ''
        : text.slice(from + start.length, to).trim();

      if (inner === '') return [];

      return [SPAN_HEADING.test(inner) ? inner : `${heading}\n\n${inner}`];
    })
    .join('\n\n');

/** The leftovers span's inner text in every audit summary comment, joined. */
export const extractLeftovers = (comments: readonly PrComment[]): string =>
  extractSpan(comments, {
    end: LEFTOVERS_END,
    heading: CANON_RESIDUALS,
    start: LEFTOVERS_START,
  });

/**
 * The text the residue tally attributes: the body, then any deferred findings
 * under their own heading, then any leftovers.
 */
export const residueText = (
  body: string,
  comments: readonly PrComment[] | undefined
): string => {
  const spans = [
    extractSpan(comments ?? [], {
      end: DEFERRED_END,
      heading: CANON_DEFER,
      start: DEFERRED_START,
    }),
    extractLeftovers(comments ?? []),
  ].filter((span) => span !== '');

  return spans.length === 0 ? body : `${body}\n\n${spans.join('\n\n')}\n`;
};

// A summary is one line: a newline would end the list item and drop the rest
// of the entry out of the unit the reader collects.
const oneLine = (text: string): string =>
  defuseMarkup(text.replaceAll(/\s+/g, ' ')).trim();

/** Opens a prose-check finding's summary, so a person's own prose pass finds it; the criterion and the quoted text follow. */
export const DRIVER_PROSE_PREFIX = 'prose on a driver hunk';

// The text a prose-check summary quotes, which may hold quotes of its own.
const DRIVER_PROSE_QUOTE = new RegExp(
  String.raw`(?<=^${DRIVER_PROSE_PREFIX} \([^)]*\): ").*?(?="(?: Fix: |$))`
);

// A double quote opens a quoted span only when no letter or digit precedes it
// and text follows it, and closes one only the other way round, or between two
// spaces. So an inch mark (`5"`), a bare mark or a bracketed one (`("). `) opens
// none. A span of a few punctuation marks or spaces (`". "`) needs no text. A
// quote after a digit may be an inch mark, so it closes no span that crosses a
// sentence end.
const QUOTED_SPAN =
  /(?<![\p{L}\p{N}])"([^"\p{L}\p{N}]{1,3}|(?![\s)\]},;:!?]|\.(?:\s|$))[^"]*(?:(?<![\s([{])|(?<=\s)(?="(?:\s|$))))"(?![\p{L}\p{N}])/gu;

// The first sentence of `problem`, kept whole across a double-quoted span. A
// quote inside a code span, or alone between single quotes or slashes (`'"'`,
// `/"/`), opens none. One span does break: a quotation that holds a sentence end
// and finishes on a digit (`"Done. Step 2"`) reads like an unpaired quote and a
// later inch mark, and two unpaired quotes must never pair.
const leadOf = (problem: string): string =>
  problem.slice(
    0,
    firstSentence(
      // The quote marks stay: one opens a sentence.
      problem
        .replace(DRIVER_PROSE_QUOTE, (quoted) => '_'.repeat(quoted.length))
        .replaceAll(/`[^`]*`/g, (code) => code.replaceAll('"', '_'))
        .replaceAll(/(?<=(['/]))"(?=\1)/g, '_')
        .replaceAll(QUOTED_SPAN, (span, quoted: string) =>
          /\p{N}$/u.test(quoted) && /[.!?]\s/.test(quoted) ?
            span
          : `"${'_'.repeat(quoted.length)}"`
        )
    ).length
  );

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
  const lead = leadOf(summary);
  // A summary with no sentence end would run into the tail.
  const sentence = lead === '' ? '' : asSentenceEnd(lead);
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

/** What a row shows for an impact or fix its summary did not give. */
const NOT_GIVEN_BY_REVIEW = 'not given by the review';

// A review ends its summary with a `Fix:` sentence. One that follows a sentence
// end or a closing mark opens it; the last of those wins, since the text before
// it may quote an earlier fix. With none, the last bare `Fix:` is taken, which
// cuts a summary that only mentions one in mid-sentence: nothing is lost, but
// the rest of the sentence shows as the fix.
const FIX_SENTENCE = /(?:^|(?<=[!"'.?\])`…”’])\s)Fix:\s+/gu;
const BARE_FIX = /\sFix:\s+/g;

/** `summary` on one line, split at its trailing `Fix:` sentence. */
const splitFix = (
  summary: string
): {fix: string | undefined; problem: string} => {
  const flat = summary.replaceAll(/\s+/g, ' ').trim();
  const last =
    [...flat.matchAll(FIX_SENTENCE)].pop() ??
    [...flat.matchAll(BARE_FIX)].pop();

  if (last === undefined) return {fix: undefined, problem: flat};

  return {
    fix: flat.slice(last.index + last[0].length).trim() || undefined,
    // A summary that is only a `Fix:` sentence still owes the row a sentence.
    problem: flat.slice(0, last.index).trim() || flat,
  };
};

/** One row in the residuals list's shape, as given to `leftRowLines`. */
export type LeftRow = {
  impact?: string;
  /** The row's `gaia-debt-key` fields; a row with none is not triaged. */
  key?: string;
  location: string;
  question?: string;
  severity?: string;
  summary: string;
  /** None on a row outside the left list, which has no reason to give. */
  tag?: ReasonTag;
};

/**
 * A row in the residuals list's shape: severity unless Minor, location,
 * what is wrong in one sentence, any unsettled question, the tag and the key
 * when given, then a fold holding the impact and the suggested fix. With no
 * impact given, the summary between its first sentence and its fix stands in.
 */
export const leftRowLines = (row: LeftRow): string[] => {
  const {fix, problem} = splitFix(row.summary);
  const lead = leadOf(problem);
  const sentence = lead === '' ? '' : asSentenceEnd(lead);
  const impact =
    oneLine(row.impact ?? '') ||
    oneLine(problem.slice(lead.length)) ||
    NOT_GIVEN_BY_REVIEW;
  const severity =
    row.severity === undefined || row.severity === 'Minor' ?
      ''
    : `**${oneLine(row.severity)}** `;
  const question =
    row.question === undefined ? undefined : oneLine(row.question);
  const key =
    row.key === undefined ? '' : ` <!-- gaia-debt-key: v1 ${row.key} -->`;
  const tag = row.tag === undefined ? '' : ` ${row.tag}`;

  return [
    `- ${severity}${codeSpan(oneLine(row.location))} ${oneLine(sentence)}${unsettledTail(question)}${tag}${key}`,
    `  ${ROW_DETAIL_OPEN}`,
    '',
    `  Impact: ${impact}`,
    '',
    `  Suggested fix: ${fix === undefined ? NOT_GIVEN_BY_REVIEW : oneLine(fix)}`,
    '',
    `  ${FOLDED_DETAIL_CLOSE}`,
  ];
};

/** An entry's row, keyed for the residue reader unless a person kept it. */
export const leftoverRow = (entry: LeftoverEntry): LeftRow => {
  const tag = entry.tag ?? REASON_TAGS.anotherRun;

  return {
    ...(isTriagedTag(tag) ?
      {
        key: `class=${oneLine(entry.class)} path=${oneLine(entry.path)} line=${entry.line}`,
      }
    : {}),
    ...(entry.impact === undefined ? {} : {impact: entry.impact}),
    location: `${entry.path}:${entry.line}`,
    ...(entry.question === undefined ? {} : {question: entry.question}),
    ...(entry.severity === undefined ? {} : {severity: entry.severity}),
    summary: entry.summary,
    tag,
  };
};

/**
 * The whole span: the keyed entries, for the residue reader. An entry a
 * person kept has no key and is listed outside it.
 */
export const renderLeftovers = (entries: readonly LeftoverEntry[]): string => {
  const items = entries
    .filter((entry) => isTriagedTag(entry.tag))
    .flatMap((entry) => leftRowLines(leftoverRow(entry)));

  // With no entry the span stays, holding nothing a reader sees.
  return [LEFTOVERS_START, ...items, LEFTOVERS_END].join('\n');
};
