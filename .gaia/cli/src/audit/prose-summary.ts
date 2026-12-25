/**
 * Writes a prose finding's summary and reads it back. The residue row code
 * matches the quoted text with a pattern of its own, so a change to the layout
 * has to reach both.
 */
import {PROSE_CHECK_PREFIX} from '../residue/left-row.js';

type ProseReport = {criterion: string; fix: string; text: string};

export const proseSummary = ({criterion, fix, text}: ProseReport): string =>
  `${PROSE_CHECK_PREFIX} (${criterion}): "${text}" Fix: ${fix}`;

/** Whether `summary` is a prose finding's. */
export const isProseSummary = (summary: string): boolean =>
  summary.startsWith(`${PROSE_CHECK_PREFIX} (`);

const PROSE_SUMMARY = new RegExp(
  String.raw`^${PROSE_CHECK_PREFIX} \(([^)]*)\): "([\s\S]*?)" Fix: `
);

/** The criterion, in lower case, and the quoted text of a prose finding's summary; undefined when it does not read as one. */
export const readProseSummary = (
  summary: string
): Pick<ProseReport, 'criterion' | 'text'> | undefined => {
  const [, criterion, text] = PROSE_SUMMARY.exec(summary) ?? [];

  return criterion === undefined || text === undefined ?
      undefined
    : {criterion: criterion.trim().toLowerCase(), text};
};

// The prompt's criteria (prose-check.md) that call a true sentence badly
// written. Any other criterion, one this list has never seen included, counts
// as calling it false.
const STYLE_CRITERIA = new Set(['brief', 'leading-words', 'no-op']);

/** How readily a prose finding left unfixed parks a run that reads the whole branch. */
export const WORDING_WEIGHT = {always: 2, ifAuthored: 1, never: 0} as const;

/**
 * The weight of a prose finding by its criterion. One side of a contradiction
 * is always on a changed line, since the prompt reports an older line only when
 * the changes made it false. A summary that does not read as one weighs most.
 */
export const wordingWeight = (summary: string): number => {
  const criterion = readProseSummary(summary)?.criterion;

  if (criterion === undefined || criterion === 'consistent') {
    return WORDING_WEIGHT.always;
  }

  return STYLE_CRITERIA.has(criterion) ?
      WORDING_WEIGHT.never
    : WORDING_WEIGHT.ifAuthored;
};
