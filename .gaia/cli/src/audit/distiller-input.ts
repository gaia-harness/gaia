/**
 * The one file the requirement distiller reads: captures, closing issues and
 * the PR description, capped to fit its window and closed by an end marker
 * only a full read can echo.
 */
import {createHash} from 'node:crypto';
import type {CaptureKind} from './state.js';

export type CaptureRow = {kind: CaptureKind; text: string; ts: string};

export type PullRequestContext = {
  description: string;
  issues: {body: string; number: number; title: string}[];
};

// Past about this many tokens of input the oldest captures are dropped, so a
// long-running branch still fits the distiller's window with room to reason.
const INPUT_TOKEN_CAP = 150_000;
const CHARACTERS_PER_TOKEN = 4;

// What renderDistillerInput adds around a row's text: the `## n. kind at ts`
// header and the four newlines around the row. The index is counted at
// seven digits, far past any real row count.
const ROW_FRAMING_CHARACTERS = 20;

/** Drops the oldest rows until the whole input fits under the cap. */
export const capRows = (
  rows: readonly CaptureRow[],
  fixedCharacters: number
): {dropped: number; kept: CaptureRow[]} => {
  const budget = INPUT_TOKEN_CAP * CHARACTERS_PER_TOKEN - fixedCharacters;
  const kept: CaptureRow[] = [];
  let used = 0;

  for (const row of rows.toReversed()) {
    used +=
      row.text.length +
      row.kind.length +
      row.ts.length +
      ROW_FRAMING_CHARACTERS;
    if (used > budget) break;
    kept.unshift(row);
  }

  return {dropped: rows.length - kept.length, kept};
};

/** The one input file the distiller reads, sources labelled. */
export const renderDistillerInput = (
  rows: readonly CaptureRow[],
  context: PullRequestContext,
  droppedRows: number
): string => {
  const sections: string[] = ['# Captures, oldest first', ''];

  if (droppedRows > 0) {
    sections.push(
      `(${droppedRows} oldest capture rows were left out to fit the input cap.)`,
      ''
    );
  }

  rows.forEach((row, index) => {
    sections.push(
      `## ${index + 1}. ${row.kind} at ${row.ts}`,
      '',
      row.text,
      ''
    );
  });

  if (rows.length === 0) sections.push('(no captures)', '');

  for (const issue of context.issues) {
    sections.push(
      `# issue #${issue.number}: ${issue.title}`,
      '',
      issue.body,
      ''
    );
  }

  sections.push('# PR description', '', context.description || '(empty)', '');

  return sections.join('\n');
};

// The marker is a digest of the input, so only a distiller that read to the
// last line can echo it; the same input always gives the same marker.
export const withEndMarker = (
  input: string
): {marker: string; text: string} => {
  const marker = `END-${createHash('sha256').update(input).digest('hex').slice(0, 16)}`;

  return {marker, text: `${input}\n# End of input\n\n${marker}\n`};
};
