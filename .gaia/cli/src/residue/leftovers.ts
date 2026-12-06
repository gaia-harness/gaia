/**
 * The audit's leftovers block: a span in the audit's summary comment holding
 * one keyed entry per leftover, under the same accepted-residuals heading and
 * `gaia-debt-key` grammar the PR-body reader parses. The audit driver writes
 * it; the residue tally appends it to the body it attributes, so a PR audited
 * by the driver and a PR whose body carries the old headings read the same.
 */
import {CANON_ACCEPT} from './attribution.js';

/** The first line of the summary comment; the driver finds it by this. */
export const SUMMARY_MARKER = '<!-- gaia-audit-summary -->';

/**
 * Authors who can write to the repository; a stranger's comment is not read.
 * The one definition: the codify tally imports it too.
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
  summary: string;
};

export type PrComment = {
  authorAssociation?: null | string;
  body?: null | string;
};

/**
 * The span's inner text in every audit summary comment that carries one,
 * joined. Only a comment that opens with the summary marker and comes from a
 * repository writer counts: anyone can comment on a pull request, and a span
 * in their comment must not read as the audit's own record.
 */
export const extractLeftovers = (comments: readonly PrComment[]): string =>
  comments
    .flatMap(({authorAssociation, body}) => {
      const text = body ?? '';

      if (
        !text.startsWith(SUMMARY_MARKER) ||
        !TRUSTED_AUTHOR_ASSOCIATIONS.has(authorAssociation ?? '')
      )
        return [];

      const start = text.indexOf(LEFTOVERS_START);
      const end = text.indexOf(LEFTOVERS_END, start);

      return start === -1 || end === -1 ?
          []
        : [text.slice(start + LEFTOVERS_START.length, end).trim()];
    })
    .join('\n\n');

/** The text the residue tally attributes: the body, then any leftovers. */
export const residueText = (
  body: string,
  comments: readonly PrComment[] | undefined
): string => {
  const leftovers = extractLeftovers(comments ?? []);

  return leftovers === '' ? body : `${body}\n\n${leftovers}\n`;
};

// A summary is one line: a newline would end the list item and drop the rest
// of the entry out of the unit the reader collects.
// A comment opener or terminator in model-written text would end or forge the
// entry's own key comment, so both are broken apart.
const oneLine = (text: string): string =>
  text
    .replaceAll(/\s+/g, ' ')
    .replaceAll('<!--', '<!- -')
    .replaceAll('-->', '- ->')
    .trim();

/** The whole span, entries keyed for the residue reader. */
export const renderLeftovers = (entries: readonly LeftoverEntry[]): string => {
  const items = entries.map(
    (entry) =>
      `- \`${oneLine(entry.path)}:${entry.line}\` (${oneLine(entry.class)}) ${oneLine(entry.summary)} <!-- gaia-debt-key: v1 class=${oneLine(entry.class)} path=${oneLine(entry.path)} line=${entry.line} -->`
  );

  return [
    LEFTOVERS_START,
    CANON_ACCEPT,
    '',
    ...(items.length === 0 ? ['None.'] : items),
    LEFTOVERS_END,
  ].join('\n');
};
