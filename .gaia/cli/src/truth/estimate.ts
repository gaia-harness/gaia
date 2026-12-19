/**
 * How many false statements no judge saw: capture-recapture over the falses
 * the confirm step held. Two judges use Chapman's estimator, three use
 * Schnabel's with the +1 correction. A stratum where too few falses were
 * caught twice is unstable: reported, never counted.
 */
import {seededRandom} from './random.js';

/** Which judge called a held false false; `null` when no second judge looked. */
export type Capture = readonly [first: boolean, second: boolean | null];

export type StratumEstimate = {
  isStable: boolean;
  /** The first judge's catch rate, measured on what the second caught. */
  recall: null | number;
  total: number;
  unseen: number;
};

type CapturedFile = {
  captures: readonly Capture[];
  path: string;
  stratum: string;
};

/** The whole run passes when fewer unseen falses than this are estimated. */
const UNSEEN_BAR = 10;

const round = (value: number, digits = 2): number =>
  Number(value.toFixed(digits));

const countOf = <Item>(
  items: readonly Item[],
  matches: (item: Item) => boolean
): number => items.filter((item) => matches(item)).length;

/**
 * Chapman over the claims two judges read. Claims only the first read are
 * scaled by the catch rate that overlap measures.
 */
export const estimateStratum = (
  captures: readonly Capture[]
): StratumEstimate => {
  const twice = captures.filter(([, second]) => second !== null);
  const first = countOf(twice, ([caught]) => caught);
  const second = countOf(twice, ([, caught]) => caught === true);
  const both = countOf(twice, ([a, b]) => a && b === true);
  const once = countOf(captures, ([caught, other]) => caught && other === null);
  const chapman = ((first + 1) * (second + 1)) / (both + 1) - 1;
  const rate = (both + 1) / (second + 1);
  const scaled = once / rate;

  return {
    isStable: both >= 2,
    recall: second === 0 ? null : round(rate, 3),
    total: round(chapman + scaled),
    unseen: round(chapman - (first + second - both) + scaled - once),
  };
};

/** Schnabel over three judges' capture histories, in the order they judged. */
export const estimateThreeJudges = (
  histories: readonly (readonly boolean[])[]
): {isStable: boolean; total: number; unseen: number} => {
  const marked = new Set<number>();
  const catches: number[] = [];
  let weighted = 0;
  let recaptures = 0;

  for (const judge of [0, 1, 2]) {
    const caught = histories.flatMap((history, index) =>
      history[judge] ? [index] : []
    );

    catches.push(caught.length);

    if (judge > 0) {
      weighted += caught.length * marked.size;
      recaptures += countOf(caught, (index) => marked.has(index));
    }

    for (const index of caught) marked.add(index);
  }

  const total = weighted / (recaptures + 1);

  return {
    isStable:
      recaptures >= 2 && total >= marked.size && Math.min(...catches) > 0,
    total: round(total),
    unseen: round(Math.max(0, total - marked.size)),
  };
};

/** The stable strata's unseen falses against the bar. */
export const summarizeEstimate = (
  strata: Readonly<Record<string, {isStable: boolean; unseen: number}>>
): {isBelowBar: boolean; unseen: number; unstable: string[]} => {
  const entries = Object.entries(strata);
  const unseen = round(
    entries.reduce((sum, [, row]) => sum + (row.isStable ? row.unseen : 0), 0)
  );

  return {
    isBelowBar: unseen < UNSEEN_BAR,
    unseen,
    unstable: entries.filter(([, row]) => !row.isStable).map(([name]) => name),
  };
};

const groupByStratum = (
  files: readonly CapturedFile[]
): Map<string, CapturedFile[]> => {
  const groups = new Map<string, CapturedFile[]>();

  for (const file of files) {
    groups.set(file.stratum, [...(groups.get(file.stratum) ?? []), file]);
  }

  return groups;
};

/** The 5th, 50th and 95th percentile of unseen falses, resampling files within each stable stratum. */
export const bootstrapUnseen = (
  files: readonly CapturedFile[],
  {draws = 5000, seed = 1}: {draws?: number; seed?: number} = {}
): {p05: number; p50: number; p95: number} => {
  const random = seededRandom(seed);
  const strata = [...groupByStratum(files).values()].filter(
    (group) => estimateStratum(group.flatMap(({captures}) => captures)).isStable
  );
  const sums = Array.from({length: draws}, () =>
    strata.reduce((sum, group) => {
      const drawn = group.flatMap(
        () => group[Math.floor(random() * group.length)]?.captures ?? []
      );

      return sum + estimateStratum(drawn).unseen;
    }, 0)
  ).toSorted((a, b) => a - b);

  const at = (quantile: number): number =>
    round(sums[Math.floor(quantile * (draws - 1))] ?? 0, 1);

  return {p05: at(0.05), p50: at(0.5), p95: at(0.95)};
};
