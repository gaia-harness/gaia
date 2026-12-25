/** A prose finding's summary, written and read back in one place. */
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
