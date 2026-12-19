/** Splits each step's work into the batches one model call takes. */
import {sample, seededRandom} from './random.js';
import {isProse} from './scope.js';
import type {Tree} from './tree.js';
import type {Chunk, Claim, Verdict} from './types.js';

/** A claim that needs a second look, with what the judges said. */
export type DoubtfulClaim = Claim & {
  v1?: Verdict;
  v2?: Verdict;
  why: 'disagree' | 'false' | 'soft' | 'unsure';
};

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

/** The batches a second judge reads: all prose, and a random `share` of each code stratum. */
export const secondLookBatches = (
  batches: readonly (readonly Claim[])[],
  {seed, share}: {seed: number; share: number}
): (readonly Claim[])[] => {
  const random = seededRandom(seed);
  const stratumOfBatch = (batch: readonly Claim[]): string =>
    batch[0]?.stratum ?? '';
  const chosen = new Set(
    batches.filter((batch) => isProse(stratumOfBatch(batch)))
  );

  for (const stratum of new Set(
    batches.map((batch) => stratumOfBatch(batch))
  )) {
    const own = batches.filter((batch) => stratumOfBatch(batch) === stratum);

    if (!isProse(stratum)) {
      const count = Math.ceil(own.length * share);

      for (const batch of sample(own, count, random)) chosen.add(batch);
    }
  }

  return batches.filter((batch) => chosen.has(batch));
};

const doubtAbout = (
  first: undefined | Verdict,
  second: undefined | Verdict
): DoubtfulClaim['why'] | undefined => {
  const said = [first, second].filter((row) => row !== undefined);

  if (said.some(({verdict}) => verdict === 'false')) return 'false';
  if (said.some(({verdict}) => verdict === 'unsure')) return 'unsure';
  if (new Set(said.map(({verdict}) => verdict)).size > 1) return 'disagree';

  return said.some(({soft}) => soft) ? 'soft' : undefined;
};

/** Every claim called false, disputed, undecided or true only on a loose reading. */
export const doubtfulClaims = (
  claims: readonly Claim[],
  first: ReadonlyMap<string, Verdict>,
  second: ReadonlyMap<string, Verdict>
): DoubtfulClaim[] =>
  claims.flatMap((claim) => {
    const v1 = first.get(claim.id);
    const v2 = second.get(claim.id);
    const why = doubtAbout(v1, v2);

    return why === undefined ? [] : [{...claim, v1, v2, why}];
  });
