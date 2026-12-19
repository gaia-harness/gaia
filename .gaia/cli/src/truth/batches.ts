/** Splits each step's work into the batches one model call takes. */
import type {Tree} from './tree.js';
import type {Chunk, Claim, Verdict} from './types.js';

/** A claim that needs a second look, with what the judge said. */
export type DoubtfulClaim = Claim & {
  v1: Verdict;
  why: 'false' | 'gone' | 'soft' | 'unsure';
};

/** What names a row among those asked for: its id, or a range of text its place. */
export const rowKey = ({
  end,
  id,
  path,
  start,
}: {
  end?: number;
  id?: string;
  path?: string;
  start?: number;
}): string => id ?? `${path}:${start}-${end}`;

/** One extraction or wording call reads about this much, and no range is longer. */
export const BATCH_WORDS = 4000;

type Range = {end: number; start: number};

type SourceFile = {
  path: string;
  /** The lines to read; without it, the whole file. */
  ranges?: readonly Range[];
  stratum: string;
  text: string;
};

// A batch closes at a file's end once it holds its size, and inside a file
// only past this much more, so one judge reads a file's claims together.
const OVERSIZE = 1.6;

const countWords = (text: string): number =>
  text.split(/\s+/).filter((word) => word !== '').length;

/** The lines that print something, once each, as ranges to read for wording. */
export const messageLines = (
  claims: readonly Pick<Claim, 'line' | 'path' | 'stratum' | 'surface'>[],
  tree: Tree
): Chunk[] => {
  const chunks = claims
    .filter(({surface}) => surface === 'message')
    .map(({line, path, stratum}): [string, Chunk] => [
      `${path}:${line}`,
      {
        end: line,
        path,
        start: line,
        stratum,
        words: countWords(tree.lines(path)?.[line - 1] ?? ''),
      },
    ]);

  return [...new Map(chunks).values()];
};

// Released entries are history; only the unreleased section states the present.
/** The first and last line of the file that state the present. */
export const readableRange = ({
  path,
  text,
}: Pick<SourceFile, 'path' | 'text'>): [number, number] => {
  const lines = text.split('\n');
  const last = lines.at(-1) === '' ? lines.length - 1 : lines.length;

  if (path !== 'CHANGELOG.md') return [1, last];

  const from = lines.findIndex((line) => line.startsWith('## [Unreleased]'));
  const length = lines
    .slice(from + 1)
    .findIndex((line) => line.startsWith('## ['));

  return from === -1 ?
      [1, 0]
    : [from + 1, length === -1 ? last : from + 1 + length];
};

const splitRange = (
  {path, stratum, text}: SourceFile,
  {end, start: first}: Range,
  mostWords: number
): Chunk[] => {
  const lines = text.split('\n');
  const chunks: Chunk[] = [];
  let start = first;
  let words = 0;

  for (let line = first; line <= end; line += 1) {
    const added = countWords(lines[line - 1] ?? '');

    if (words > 0 && words + added > mostWords) {
      chunks.push({end: line - 1, path, start, stratum, words});
      start = line;
      words = 0;
    }

    words += added;
  }

  return words === 0 ? chunks : [...chunks, {end, path, start, stratum, words}];
};

/** The ranges to read, each split at `mostWords`. */
export const chunkFiles = (
  files: readonly SourceFile[],
  mostWords: number
): Chunk[] =>
  files.flatMap((file) => {
    const [first, last] = readableRange(file);

    return (file.ranges ?? [{end: last, start: first}]).flatMap((range) =>
      splitRange(
        file,
        {end: Math.min(range.end, last), start: Math.max(range.start, first)},
        mostWords
      )
    );
  });

/** Chunks gathered in order into batches of at most `mostWords`. */
export const groupChunks = (
  chunks: readonly Chunk[],
  mostWords: number
): Chunk[][] => {
  const batches: Chunk[][] = [];
  let size = 0;

  for (const chunk of chunks) {
    const open = batches.at(-1);

    if (open === undefined || size + chunk.words > mostWords) {
      batches.push([chunk]);
      size = chunk.words;
    } else {
      open.push(chunk);
      size += chunk.words;
    }
  }

  return batches;
};

/** Batches of about `size` claims, each file kept together where it fits. */
export const batchClaims = <Row extends {path: string}>(
  claims: readonly Row[],
  size: number
): Row[][] => {
  const batches: Row[][] = [];

  for (const claim of claims) {
    const open = batches.at(-1);
    const isFull =
      open === undefined ||
      (open.length >= size && open.at(-1)?.path !== claim.path) ||
      open.length >= size * OVERSIZE;

    if (isFull) batches.push([claim]);
    else open.push(claim);
  }

  return batches;
};

const doubtAbout = (said: Verdict): DoubtfulClaim['why'] | undefined => {
  if (said.verdict !== 'true') return said.verdict;

  return said.soft ? 'soft' : undefined;
};

/** Every claim called false or gone, undecided, or true only on a loose reading. */
export const doubtfulClaims = (
  claims: readonly Claim[],
  verdicts: ReadonlyMap<string, Verdict>
): DoubtfulClaim[] =>
  claims.flatMap((claim) => {
    const v1 = verdicts.get(claim.id);
    const why = v1 && doubtAbout(v1);

    return v1 === undefined || why === undefined ? [] : [{...claim, v1, why}];
  });
