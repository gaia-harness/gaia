/** Seeded randomness, so a run's samples can be drawn again. */
import {createHash} from 'node:crypto';

const RANGE = 2 ** 32;

/** The next number in [0, 1) on each call: a hash of the seed and the call's number. */
export const seededRandom = (seed: number): (() => number) => {
  let calls = 0;

  return () => {
    calls += 1;

    return (
      createHash('sha256').update(`${seed}:${calls}`).digest().readUInt32BE() /
      RANGE
    );
  };
};

/** `count` items drawn without replacement, in their original order. */
export const sample = <Item>(
  items: readonly Item[],
  count: number,
  random: () => number
): Item[] => {
  const indexes = items.map((_item, index) => index);

  for (let index = indexes.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));

    [indexes[index], indexes[other]] = [indexes[other]!, indexes[index]!];
  }

  return indexes
    .slice(0, count)
    .toSorted((a, b) => a - b)
    .map((index) => items[index]!);
};
