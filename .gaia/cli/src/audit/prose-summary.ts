/**
 * Writes a prose finding's summary and reads it back. The residue row code
 * matches the quoted text with a pattern of its own, so a change to the layout
 * has to reach both.
 */
import {
  onOneLine,
  PROSE_CHECK_PREFIX,
  PROSE_CRITERION,
} from '../residue/left-row.js';

type ProseReport = {criterion: string; fix: string; text: string};

export const proseSummary = ({criterion, fix, text}: ProseReport): string =>
  `${PROSE_CHECK_PREFIX} (${criterion}): "${text}" Fix: ${fix}`;

/** Whether `summary` is a prose finding's. */
export const isProseSummary = (summary: string): boolean =>
  summary.startsWith(`${PROSE_CHECK_PREFIX} (`);

const PROSE_SUMMARY = new RegExp(
  String.raw`^${PROSE_CHECK_PREFIX} \((${PROSE_CRITERION})\): "([\s\S]*?)" Fix: `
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

// The prompt's criteria (prose-check.md) as a model may word them. A style one
// calls a true sentence badly written, so it must be the whole criterion, less
// any list number and punctuation around it: `brief, accurate` also says the
// sentence is false. A consistency one may name a contradiction. Any other
// wording says, or may say, that the sentence is false.
const STYLE_CRITERION =
  /^(?:brief|brevity|leading[ -]?words?|no[ -]?op)[^a-z]*$/;
const CONTRADICTION_CRITERION = /consisten|contradict|conflict/;

/** How readily a prose finding left unfixed parks a run that reads the whole branch. */
export const WORDING_WEIGHT = {always: 2, ifAuthored: 1, never: 0} as const;

/**
 * The weight of a prose finding by its criterion. A contradiction weighs most,
 * since its other side can be on a changed line when the line it names is not.
 * A summary that does not read as one weighs most too.
 */
export const wordingWeight = (summary: string): number => {
  const criterion = readProseSummary(summary)?.criterion.replace(
    /^[^a-z]+/,
    ''
  );

  if (criterion === undefined) return WORDING_WEIGHT.always;
  if (STYLE_CRITERION.test(criterion)) return WORDING_WEIGHT.never;

  return CONTRADICTION_CRITERION.test(criterion) ?
      WORDING_WEIGHT.always
    : WORDING_WEIGHT.ifAuthored;
};

/**
 * Whether two prose summaries quote the same text, so what a person accepted of
 * one covers the other: each check words the criterion and the fix anew. An
 * accept never covers a finding whose criterion weighs more than its own: a
 * style accept says nothing about truth, nor a truth accept about a
 * contradiction.
 */
export const isSameProseDefect = (
  accepted: string,
  raised: string
): boolean => {
  const before = readProseSummary(accepted);
  const now = readProseSummary(raised);

  return (
    before !== undefined &&
    now !== undefined &&
    onOneLine(before.text) === onOneLine(now.text) &&
    wordingWeight(raised) <= wordingWeight(accepted)
  );
};
