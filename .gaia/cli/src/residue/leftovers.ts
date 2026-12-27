/**
 * The audit's leftovers block: a span in the audit's summary comment holding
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
  /** The commit `line` counts in, when this run knows it; never recorded. */
  raisedAt?: string;
  /** The stated requirement it breaks. */
  requirement?: string;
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

/** An entry's row, keyed for the residue reader unless a person kept it. */
export const leftoverRow = (
  entry: LeftoverEntry,
  label?: RowLabel
): LeftRow => {
  const tag = entry.tag ?? REASON_TAGS.anotherRun;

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
