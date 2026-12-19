/**
 * The claims a finished run writes to the ledger: its own rows, and the old
 * rows of what it did not judge. A sentence is known by its quoted text and
 * its place in the file, since a model words the same claim differently.
 */
import type {Effects} from '../audit/effects.js';
import {lineOf} from '../fitness/markdown.js';
import {escapeRegExp} from '../util/escape-regexp.js';
import {resolveEvidence} from './evidence.js';
import type {FixRecord} from './fix-store.js';
import {groupBy} from './group-by.js';
import {lineHashAt, toLedgerRow} from './ledger.js';
import type {LedgerRow, LocatedRow} from './ledger.js';
import {confirmTree, readStart} from './run-record.js';
import type {RunRecord} from './run-record.js';
import {readSpend} from './run-store.js';
import {settleRun} from './settle.js';
import {readPlan, STAGES} from './stage-plan.js';
import {openTree} from './tree.js';
import type {Tree} from './tree.js';

export type SettledRow = {
  /** The second look found no such statement. */
  isGone: boolean;
  isJudged: boolean;
  /** It came from the ledger, not from reading the text. */
  isRechecked: boolean;
  row: LedgerRow;
};

/** Where a quote, or the sentences it stands in, are in the file: the quote's first line, and the first and last character. */
type Place = {end: number; line: number; start: number};

type Rows = {old: readonly LocatedRow[]; settled: readonly SettledRow[]};

/** Each claim's share of every batch it was in. */
const costByClaim = (
  effects: Effects,
  runFolder: string
): Map<string, number> => {
  const {usdByBatch} = readSpend(effects, runFolder);
  const costs = new Map<string, number>();

  for (const {id, rows} of STAGES.flatMap((stage) =>
    readPlan<{id?: string}>(effects, runFolder, stage)
  )) {
    for (const row of rows) {
      // A range to read has no id: only judging is counted.
      if (row.id !== undefined) {
        costs.set(
          row.id,
          (costs.get(row.id) ?? 0) + (usdByBatch[id] ?? 0) / rows.length
        );
      }
    }
  }

  return costs;
};

/** The run's claims as ledger rows, each on the evidence that settled it. */
export const settledRows = (
  effects: Effects,
  runFolder: string,
  {
    fixes,
    record,
    tree,
  }: {
    fixes: Readonly<Record<string, FixRecord>>;
    record: RunRecord;
    tree: Tree;
  }
): SettledRow[] => {
  const current = openTree(effects, confirmTree(runFolder, record));
  const costs = costByClaim(effects, runFolder);
  const rechecked = new Set(
    readStart(effects, runFolder).recheck.map(({id}) => id)
  );

  return settleRun(effects, runFolder, tree).claims.map(
    ({claim, confirmation, evidence, judges, verdict}) => {
      const resolved = resolveEvidence(
        judges.includes('confirm') ? current : tree,
        evidence
      );
      const isFixed = fixes[claim.id]?.isDone === true;

      return {
        isGone: verdict === 'gone',
        isJudged: judges.length > 0,
        isRechecked: rechecked.has(claim.id),
        row: toLedgerRow(tree, {
          claim,
          costUsd: Number((costs.get(claim.id) ?? 0).toFixed(4)),
          evidence:
            resolved.isOk ? resolved.evidence : {citations: [], searches: []},
          judges,
          sha: record.commit,
          verdict: verdict === 'gone' ? 'unsure' : verdict,
          ...(isFixed && confirmation?.action && {fix: confirmation.action}),
        }),
      };
    }
  );
};

/** Where the row's quote stands, nearest the row's line, whatever its line breaks. */
const quotePlace = (
  text: string,
  {line, quote = ''}: LedgerRow
): Place | undefined => {
  const words = quote.split(/\s+/).filter((word) => word !== '');

  if (words.length === 0) return undefined;

  const pattern = words.map((word) => escapeRegExp(word)).join(String.raw`\s+`);

  return [...text.matchAll(new RegExp(pattern, 'g'))]
    .map(({0: found, index}) => ({
      end: index + found.length - 1,
      line: lineOf(text, index),
      start: index,
    }))
    .toSorted((a, b) => Math.abs(a.line - line) - Math.abs(b.line - line))[0];
};

// A `.`, `!` or `?`, and what closes around it, before a space or the line's
// end. Not after an abbreviation such as `e.g.`.
const SENTENCE_END = /(?<!\b(?:e\.g|i\.e|vs|cf))[.!?]["'`)\]*_]*(?=\s|$)/g;

// A wrapped line goes on in lower case. Outside Markdown only comments wrap;
// other lines are code or listings, each one its own.
const isWrapped = (path: string, before: string, line: string): boolean => {
  const marker = path.endsWith('.md') ? /^\s*/ : /^\s*(?:\/\/|#|\*)\s*/;
  const body = line.replace(marker, '');

  return (
    marker.test(before) &&
    marker.test(line) &&
    /^[(`a-z]/.test(body) &&
    !/^[\w-]+:/.test(body)
  );
};

/** The character offset each sentence of the file starts at. */
const sentenceStarts = (path: string, lines: readonly string[]): number[] => {
  const starts: number[] = [];
  let offset = 0;

  for (const [index, line] of lines.entries()) {
    if (index === 0 || !isWrapped(path, lines[index - 1]!, line)) {
      starts.push(offset);
    }

    const cells = line.startsWith('|') ? [...line.matchAll(/\|/g)] : [];

    for (const {0: found, index: at} of [
      ...line.matchAll(SENTENCE_END),
      ...cells,
    ]) {
      starts.push(offset + at + found.length);
    }

    offset += line.length + 1;
  }

  return starts.toSorted((a, b) => a - b);
};

/** The whole sentences a quote stands in. */
const widened = (
  starts: readonly number[],
  {end, line, start}: Place
): Place => ({
  end: (starts.find((at) => at > end) ?? Number.POSITIVE_INFINITY) - 1,
  line,
  start: starts.findLast((at) => at <= start) ?? 0,
});

const isAmong = (places: readonly Place[], place: Place | undefined): boolean =>
  place !== undefined &&
  places.some(({end, start}) => start <= place.end && place.start <= end);

/** A row the next run judges again, with no fix on record. */
const unsure = ({fix: _fix, ...row}: LedgerRow): LedgerRow => ({
  ...row,
  verdict: 'unsure',
});

/** A row judged again is a copy of its old row, so every part is equal. */
const rowKey = ({claim, line, path, quote}: LedgerRow): string =>
  JSON.stringify([path, line, quote, claim]);

const placesIn = (rows: readonly {place: Place | undefined}[]): Place[] =>
  rows.flatMap(({place}) => place ?? []);

/** The next ledger's claims for one file. */
const nextRowsOf = (
  tree: Tree,
  path: string,
  {old, settled}: Rows
): LedgerRow[] => {
  const lines = tree.lines(path) ?? [];
  const text = lines.join('\n');
  const starts = sentenceStarts(path, lines);
  const sentenceOf = (place: Place | undefined): Place | undefined =>
    place && widened(starts, place);
  const placed = settled.map((held) => ({
    ...held,
    place: sentenceOf(quotePlace(text, held.row)),
  }));
  const judged = placed.filter(({isJudged}) => isJudged);
  const judgedAgain = new Set(
    judged.filter(({isRechecked}) => isRechecked).map(({row}) => rowKey(row))
  );
  const readAgain = judged.filter(({isRechecked}) => !isRechecked);
  const judgedPlaces = placesIn(readAgain);
  const located = old.map(({isFound, row}) => {
    const quoted = quotePlace(text, row);

    return {isFound, place: sentenceOf(quoted), quoted, row};
  });
  const unchanged = located.filter(({isFound}) => isFound);
  const standing = unchanged.filter(
    ({place, row}) =>
      !judgedAgain.has(rowKey(row)) && !isAmong(judgedPlaces, place)
  );
  const isUnclear = ({place, row}: (typeof standing)[number]): boolean =>
    readAgain.some(
      (held) =>
        (held.place === undefined || place === undefined) &&
        held.row.line === row.line
    );
  // The same words on an unchanged line have their own rows. A changed row is
  // also dropped when its sentence holds the quote of an unchanged row.
  const takenPlaces = [
    ...judgedPlaces,
    ...unchanged.flatMap(({quoted}) => quoted ?? []),
  ];
  const moved = located.filter(
    ({isFound, place}) =>
      !isFound && place !== undefined && !isAmong(takenPlaces, place)
  );
  const changed = moved.map(({place, row}) => ({
    ...unsure(row),
    line: place!.line,
    lineHash: lineHashAt(tree, path, place!.line),
  }));
  const oldPlaces = placesIn([...standing, ...moved]);

  return [
    ...standing.map((held) => (isUnclear(held) ? unsure(held.row) : held.row)),
    ...changed,
    ...placed
      .filter(
        ({isGone, isJudged, isRechecked, place}) =>
          !isGone && (isJudged || (!isRechecked && !isAmong(oldPlaces, place)))
      )
      .map(({row}) => row),
  ];
};

/**
 * The next ledger's claims.
 *
 * - An old row the run judged again gives way to its new row alone.
 * - A sentence read again from the text and judged replaces all its old rows.
 *   A claim read from it and not judged is written as unsure.
 * - A sentence not judged keeps its old rows while its line is unchanged. Once
 *   the line changed they are unsure, and they go when the sentence is gone.
 * - A few quotes match nothing in the file, so nothing tells whether a judged
 *   claim and an old row on its line are one sentence. That old row is unsure.
 */
export const nextRows = (tree: Tree, {old, settled}: Rows): LedgerRow[] => {
  const oldByPath = groupBy(old, ({row}) => row.path);
  const settledByPath = groupBy(settled, ({row}) => row.path);

  return [...new Set([...oldByPath.keys(), ...settledByPath.keys()])].flatMap(
    (path) =>
      nextRowsOf(tree, path, {
        old: oldByPath.get(path) ?? [],
        settled: settledByPath.get(path) ?? [],
      })
  );
};
