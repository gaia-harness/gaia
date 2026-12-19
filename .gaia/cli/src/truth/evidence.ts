/**
 * A verdict's evidence as data: spans of the judged tree, and searches a
 * script can run again. Both are checked against the tree before a verdict is
 * accepted, and compared with a later tree to decide what to judge again.
 */
import {createHash} from 'node:crypto';
import {failure} from './gate-rows.js';
import type {Tree} from './tree.js';
import type {Citation, CitedRow, Search} from './types.js';

export type StoredCitation = Citation & {
  /** The cited lines. */
  hash: string;
  /** The cited lines with their context. */
  windowHash: string;
};

export type StoredEvidence = {
  citations: StoredCitation[];
  searches: StoredSearch[];
};

export type StoredSearch = Search & {resultHash: string};

/** An edit this close to a cited line counts as a change to it. */
const CONTEXT_LINES = 3;

// A span longer than this points at a file, not at the line that decides.
const MOST_CITED_LINES = 60;

const MOST_SEARCH_MATCHES = 200;

// Stands past a file's first and last line, so text added there changes the
// context of a citation at the edge.
const EDGE = '\0edge';

export const hashLines = (lines: readonly string[]): string =>
  createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);

const padded = (lines: readonly string[]): string[] => {
  const edge = Array.from({length: CONTEXT_LINES}, () => EDGE);

  return [...edge, ...lines, ...edge];
};

type Resolved<Entry> =
  {entry: Entry; isOk: true} | {isOk: false; problem: string};

const resolveCitation = (
  tree: Tree,
  citation: Citation
): Resolved<StoredCitation> => {
  const {end, path, start} = citation;
  const lines = tree.lines(path);

  if (lines === undefined) {
    return failure(`cites ${path}, which is no path in the tree`);
  }

  if (start > end || end > lines.length || end - start >= MOST_CITED_LINES) {
    return failure(`cites ${path}:${start}-${end}, which is no usable range`);
  }

  return {
    entry: {
      ...citation,
      hash: hashLines(lines.slice(start - 1, end)),
      windowHash: hashLines(
        padded(lines).slice(start - 1, end + 2 * CONTEXT_LINES)
      ),
    },
    isOk: true,
  };
};

const resolveSearch = (tree: Tree, search: Search): Resolved<StoredSearch> => {
  const found = tree.search(search);

  if (found === undefined) {
    return failure(`gives a search that cannot run: ${search.pattern}`);
  }

  if (found.length > MOST_SEARCH_MATCHES) {
    return failure(
      `gives ${search.pattern}, which matches ${found.length} lines, over the ${MOST_SEARCH_MATCHES} allowed`
    );
  }

  if (found.length !== search.matches) {
    return failure(
      `says ${search.pattern} matches ${search.matches} lines, and it matches ${found.length}`
    );
  }

  return {entry: {...search, resultHash: hashLines(found)}, isOk: true};
};

/** The evidence with its hashes, or the first reason it cannot be used. */
export const resolveEvidence = (
  tree: Tree,
  {citations, searches}: CitedRow
): {evidence: StoredEvidence; isOk: true} | {isOk: false; problem: string} => {
  const resolved = {
    citations: citations.map((citation) => resolveCitation(tree, citation)),
    searches: searches.map((search) => resolveSearch(tree, search)),
  };
  const faulty = [...resolved.citations, ...resolved.searches].find(
    (result) => !result.isOk
  );

  if (faulty !== undefined) return faulty;

  if (citations.length + searches.length === 0) {
    return failure('cites no line and gives no search');
  }

  return {
    evidence: {
      citations: resolved.citations.flatMap((result) =>
        result.isOk ? [result.entry] : []
      ),
      searches: resolved.searches.flatMap((result) =>
        result.isOk ? [result.entry] : []
      ),
    },
    isOk: true,
  };
};

/** Whether the cited lines and their context stand anywhere in the file now. */
export const isSpanUnchanged = (
  tree: Tree,
  {end, path, start, windowHash}: StoredCitation
): boolean => {
  const lines = tree.lines(path);

  if (lines === undefined) return false;

  const all = padded(lines);
  const length = end - start + 1 + 2 * CONTEXT_LINES;
  const isWindowAt = (index: number): boolean =>
    index + length <= all.length &&
    hashLines(all.slice(index, index + length)) === windowHash;

  // Most spans have not moved, and looking there first saves reading the file through.
  return isWindowAt(start - 1) || all.some((_line, index) => isWindowAt(index));
};

/** Whether a stored search still gives the result it was judged on. */
export const isSearchUnchanged = (
  tree: Tree,
  search: StoredSearch
): boolean => {
  const found = tree.search(search);

  return found !== undefined && hashLines(found) === search.resultHash;
};
