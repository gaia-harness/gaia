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

/** The items in a random order. */
export const shuffled = <Item>(
  items: readonly Item[],
  random: () => number
): Item[] => {
  const order = [...items];

  for (let index = order.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));

    [order[index], order[other]] = [order[other]!, order[index]!];
  }

  return order;
};

/** `count` items drawn without replacement, in their original order. */
export const sample = <Item>(
  items: readonly Item[],
  count: number,
  random: () => number
): Item[] =>
  shuffled(
    items.map((_item, index) => index),
    random
  )
    .slice(0, count)
    .toSorted((a, b) => a - b)
    .map((index) => items[index]!);
