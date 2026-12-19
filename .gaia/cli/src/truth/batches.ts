/** Splits each step's work into the batches one model call takes. */
import {sample, seededRandom} from './random.js';
import {isProse} from './scope.js';
import type {Chunk, Claim, Verdict} from './types.js';

/** A claim that needs a second look, with what the judges said. */
export type DoubtfulClaim = Claim & {
  v1?: Verdict;
  v2?: Verdict;
  why: 'disagree' | 'false' | 'soft' | 'unsure';
};

type SourceFile = {path: string; stratum: string; text: string};

/** The share of code-text batches a second judge reads. */
const SECOND_LOOK_SHARE = 0.2;

// A batch closes at a file's end once it holds its size, and inside a file
// only past this much more, so one judge reads a file's claims together.
const OVERSIZE = 1.6;

const countWords = (text: string): number =>
  text.split(/\s+/).filter((word) => word !== '').length;

// Released entries are history; only the unreleased section states the present.
const readableRange = ({path, text}: SourceFile): [number, number] => {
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

const splitFile = (
  file: SourceFile,
  mostWords: number
): {chunk: Chunk; words: number}[] => {
  const lines = file.text.split('\n');
  const [first, last] = readableRange(file);
  const chunks: {chunk: Chunk; words: number}[] = [];
  const {path, stratum} = file;
  let start = first;
  let words = 0;

  for (let line = first; line <= last; line += 1) {
    const added = countWords(lines[line - 1] ?? '');

    if (words > 0 && words + added > mostWords) {
      chunks.push({chunk: {end: line - 1, path, start, stratum}, words});
      start = line;
      words = 0;
    }

    words += added;
  }

  return words === 0 ? chunks : (
      [...chunks, {chunk: {end: last, path, start, stratum}, words}]
    );
};

/** Whole files, split at `mostWords`, gathered into batches of about that many words. */
export const chunkFiles = (
  files: readonly SourceFile[],
  mostWords: number
): Chunk[][] => {
  const batches: Chunk[][] = [];
  let size = 0;

  for (const {chunk, words} of files.flatMap((file) =>
    splitFile(file, mostWords)
  )) {
    const open = batches.at(-1);

    if (open === undefined || size + words > mostWords) {
      batches.push([chunk]);
      size = words;
    } else {
      open.push(chunk);
      size += words;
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

/** The batches a second judge reads: all prose, and a random share of each code stratum. */
export const secondLookBatches = (
  batches: readonly (readonly Claim[])[],
  seed: number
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
      const count = Math.ceil(own.length * SECOND_LOOK_SHARE);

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
