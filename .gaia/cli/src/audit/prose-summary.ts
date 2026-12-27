/**
 * Writes a prose finding's summary and reads it back. The residue row code
 * matches the quoted text with a pattern of its own, so a change to the layout
 * has to reach both.
 */
import {
  onOneLine,
  PROSE_CHECK_OPENING,
  PROSE_CHECK_PREFIX,
} from '../residue/left-row.js';

/** The criteria prose-check.md judges by, the only names its answer may use. */
export const PROSE_CRITERIA = [
  'accurate',
  'brief',
  'consistent',
  'leading-words',
  'no-op',
  'truthful',
] as const;

type ProseReport = {criterion: string; fix: string; text: string};

export const proseSummary = ({criterion, fix, text}: ProseReport): string =>
  `${PROSE_CHECK_PREFIX} (${criterion}): "${text}" Fix: ${fix.trim() === '' ? 'delete it' : fix}`;

const PROSE_OPENING = new RegExp(`^${PROSE_CHECK_OPENING}`);

/** Whether `summary` is a prose finding's. */
export const isProseSummary = (summary: string): boolean =>
  PROSE_OPENING.test(summary);

const PROSE_SUMMARY = new RegExp(
  String.raw`^${PROSE_CHECK_OPENING}([^)]*)\): "([\s\S]*?)" Fix: `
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

// The criteria that call a true sentence badly written. Any other, an older
// record's own wording included, counts as calling it false.
const STYLE_CRITERIA = new Set(['brief', 'leading-words', 'no-op']);

/** How readily a prose finding left unfixed parks a run that reads the whole branch. */
export const WORDING_WEIGHT = {always: 2, ifAuthored: 1, never: 0} as const;

/**
 * The weight of a prose finding by its criterion. A contradiction weighs most,
 * since its other side can be on a changed line when the line it names is not.
 * A summary that does not read as one weighs most too.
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

/**
 * Whether two prose findings quote the same text under the same criterion,
 * whatever fix each words.
 */
export const isSameProseQuote = (accepted: string, raised: string): boolean => {
  const before = readProseSummary(accepted);
  const now = readProseSummary(raised);

  if (before === undefined || now === undefined) return false;

  const quote = onOneLine(now.text);

  return (
    quote !== '' &&
    quote === onOneLine(before.text) &&
    now.criterion === before.criterion
  );
};

/**
 * Whether what a person accepted of one prose finding covers another. Never a
 * contradiction: its other side is not named, so the same quote can be a new
 * defect.
 */
export const isSameProseDefect = (accepted: string, raised: string): boolean =>
  readProseSummary(raised)?.criterion !== 'consistent' &&
  isSameProseQuote(accepted, raised);
