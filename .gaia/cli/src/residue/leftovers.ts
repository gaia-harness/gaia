/**
 * The audit's leftovers block: a span in the audit's posted summary holding
 * one keyed entry per leftover, in the `gaia-debt-key` grammar the PR-body
 * reader parses. The audit driver writes it; the residue tally appends it to
 * the body it attributes under the residuals heading, so a PR audited
 * by the driver and a PR whose body carries the old headings read the same.
 */
import {isTriagedTag, REASON_TAGS} from '../audit/reason-tags.js';
import type {ReasonTag} from '../audit/reason-tags.js';
import {CANON_DEFER, CANON_RESIDUALS} from './attribution.js';
import {leftRowLines, oneLine} from './left-row.js';
import type {LeftRow, RowLabel, RowLinks} from './left-row.js';

/** The first line of the audit's posted summary; the driver finds it by this. */
export const SUMMARY_MARKER = '<!-- gaia-audit-summary -->';

/**
 * Authors whose summary is read; a stranger's is not. An organization member or
 * a collaborator passes even with read access only.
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
  /** The question left open about it. */
  question?: string;
  /** The commit `line` counts in, when this run knows it; never recorded. */
  raisedAt?: string;
  /** The stated requirement it breaks. */
  requirement?: string;
  /** The finding's severity, when a review raised it. */
  severity?: string;
  summary: string;
  /** Why it is still in the code; `leftoverRow` gives an entry without one its tag. */
  tag?: ReasonTag;
  /** The test a test-value row is about: with `path`, what identifies the row. */
  test?: {fullName: string; signal: string};
};

export type PrComment = PrPost & {createdAt?: null | string};

export type PrReview = PrPost & {submittedAt?: null | string};

type PrPost = {
  authorAssociation?: null | string;
  body?: null | string;
};

/** Brackets the deferred findings an older record carried into a summary, which the residue tally reads too. */
export const DEFERRED_START = '<!-- gaia-audit-deferred:start -->';

export const DEFERRED_END = '<!-- gaia-audit-deferred:end -->';

// A span written before the comment showed one list opens with its own
// heading; a later one holds rows only, so the reader supplies the heading.
const SPAN_HEADING = /^#{1,6}\s/;

/**
 * The body of every audit summary on a pull request, newest first. A summary
 * is an issue comment or the body of a review. Only one that opens with the
 * summary marker and comes from a trusted author counts: anyone can comment
 * on a pull request, and a span in their text must not read as the audit's own
 * record.
 */
export const readAuditSummaries = (
  comments: readonly PrComment[],
  reviews: readonly PrReview[] = []
): string[] => {
  const posts = [
    ...comments.map(({createdAt, ...post}) => ({...post, postedAt: createdAt})),
    // A review with no submission time is a draft nobody has posted.
    ...reviews.flatMap(({submittedAt, ...post}) =>
      submittedAt ? [{...post, postedAt: submittedAt}] : []
    ),
  ];

  return posts
    .toSorted((a, b) => (b.postedAt ?? '').localeCompare(a.postedAt ?? ''))
    .flatMap(({authorAssociation, body}) =>
      (
        body?.startsWith(SUMMARY_MARKER) &&
        TRUSTED_AUTHOR_ASSOCIATIONS.has(authorAssociation ?? '')
      ) ?
        [body]
      : []
    );
};

/**
 * The newest audit summary, or an empty text when there is none. An older one
 * can list findings since fixed.
 */
const readNewestSummary = (
  comments: readonly PrComment[],
  reviews?: readonly PrReview[]
): string => readAuditSummaries(comments, reviews)[0] ?? '';

/**
 * The inner text of a summary's span between `start` and `end`, under
 * `heading` unless it opens with its own.
 */
const extractSpan = (
  summary: string,
  {end, heading, start}: {end: string; heading: string; start: string}
): string => {
  // The last marker: the audit writes its spans after every section that
  // renders model-written text, which could quote one.
  const from = summary.lastIndexOf(start);
  const to = summary.indexOf(end, from);

  const inner =
    from === -1 || to === -1 ?
      ''
    : summary.slice(from + start.length, to).trim();

  if (inner === '') return '';

  return SPAN_HEADING.test(inner) ? inner : `${heading}\n\n${inner}`;
};

/** The inner text of the leftovers span in the newest audit summary. */
export const extractLeftovers = (
  comments: readonly PrComment[],
  reviews?: readonly PrReview[]
): string =>
  extractSpan(readNewestSummary(comments, reviews), {
    end: LEFTOVERS_END,
    heading: CANON_RESIDUALS,
    start: LEFTOVERS_START,
  });

/**
 * The text the residue tally attributes: the body, then the newest audit
 * summary's deferred findings under their own heading, then its leftovers.
 */
export const residueText = (
  body: string,
  comments: readonly PrComment[] | undefined,
  reviews?: readonly PrReview[]
): string => {
  const spans = [
    extractSpan(readNewestSummary(comments ?? [], reviews), {
      end: DEFERRED_END,
      heading: CANON_DEFER,
      start: DEFERRED_START,
    }),
    extractLeftovers(comments ?? [], reviews),
  ].filter((span) => span !== '');

  return spans.length === 0 ? body : `${body}\n\n${spans.join('\n\n')}\n`;
};

/** An entry's row, keyed for the residue reader unless a person kept it. */
export const leftoverRow = (
  entry: LeftoverEntry,
  label?: RowLabel
): LeftRow => {
  // No record keeps the tag of a weak test, which no fix takes.
  const untagged =
    entry.test === undefined ? REASON_TAGS.anotherRun : REASON_TAGS.unnoticed;
  const tag = entry.tag ?? untagged;

  return {
    file: entry.path,
    ...(isTriagedTag(tag) ?
      {
        key: `class=${oneLine(entry.class)} path=${oneLine(entry.path)} line=${entry.line}`,
      }
    : {}),
    ...(entry.impact === undefined ? {} : {impact: entry.impact}),
    ...(label === undefined ? {} : {label}),
    lines: [entry.line],
    ...(entry.question === undefined ? {} : {question: entry.question}),
    ...(entry.raisedAt === undefined ? {} : {raisedAt: entry.raisedAt}),
    ...(entry.requirement === undefined ?
      {}
    : {requirement: entry.requirement}),
    ...(entry.severity === undefined ? {} : {severity: entry.severity}),
    summary: entry.summary,
    tag,
  };
};

/** How a list shows its rows: where titles link, and each entry's label on a rerun. */
export type RowView = {
  labelOf?: (entry: LeftoverEntry) => RowLabel | undefined;
  links?: RowLinks;
};

/**
 * The whole span: the keyed entries, for the residue reader. An entry a
 * person kept has no key and is listed outside it.
 */
export const renderLeftovers = (
  entries: readonly LeftoverEntry[],
  {labelOf, links}: RowView = {}
): string => {
  const items = entries
    .filter((entry) => isTriagedTag(entry.tag))
    .flatMap((entry) =>
      leftRowLines(leftoverRow(entry, labelOf?.(entry)), links)
    );

  // With no entry the span stays, holding nothing a reader sees.
  return [LEFTOVERS_START, ...items, LEFTOVERS_END].join('\n');
};
