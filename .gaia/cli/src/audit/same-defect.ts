/**
 * The summaries of the findings recorded beside another one, each naming that
 * origin's id: the same defect in another file, which is the origin's own
 * summary behind a prefix, and a reference the origin's fix left stale. Also the
 * summary of an entry joined from two findings, which holds both of theirs.
 */
import {escapeRegExp} from '../util/escape-regexp.js';

const PREFIX = 'the same defect as ';
const SUFFIX = ':';

const LEADING_PREFIX = new RegExp(
  String.raw`^${escapeRegExp(PREFIX)}(?<id>\S+)${escapeRegExp(SUFFIX)}\s*`
);

const JOINED_SEPARATOR = '; also on this line: ';

/** The summary of the one entry two findings on one line are joined into. */
export const joinedSummary = (summaries: readonly string[]): string =>
  summaries.join(JOINED_SEPARATOR);

/** The summaries a joined one holds; any other summary alone. */
export const summariesIn = (summary: string): string[] =>
  summary.split(JOINED_SEPARATOR);

/** What the summary of a finding for `id`'s defect in another file starts with. */
export const sameDefectPrefix = (id: string): string =>
  `${PREFIX}${id}${SUFFIX}`;

/** The id such a summary names; undefined for any other summary. */
export const sameDefectOrigin = (summary: string): string | undefined =>
  LEADING_PREFIX.exec(summary)?.groups?.id;

/** `summary` without that prefix, or the several a sibling of a sibling carries. */
export const withoutSameDefect = (summary: string): string => {
  let rest = summary;

  while (LEADING_PREFIX.test(rest)) rest = rest.replace(LEADING_PREFIX, '');

  return rest;
};

const STALE_PREFIX = 'a reference the fix for ';
const STALE_SUFFIX = ' left stale';

const STALE_ORIGIN = new RegExp(
  String.raw`^${STALE_PREFIX}(?<id>\S+)${STALE_SUFFIX}$`
);

/** The summary of a reference the fix for `id` left stale. */
export const staleReferenceSummary = (id: string): string =>
  `${STALE_PREFIX}${id}${STALE_SUFFIX}`;

/** The id such a summary names; undefined for any other summary. */
export const staleReferenceOrigin = (summary: string): string | undefined =>
  STALE_ORIGIN.exec(summary)?.groups?.id;
