import {describe, expect, test} from 'vitest';
import {
  bootstrapUnseen,
  estimateStratum,
  estimateThreeJudges,
  summarizeEstimate,
} from './estimate.js';
import type {Capture} from './estimate.js';

const repeat = <History>(history: History, count: number): History[] =>
  Array.from({length: count}, () => history);
const captures = (counts: {both: number; first: number; second: number}) => [
  ...repeat<Capture>([true, true], counts.both),
  ...repeat<Capture>([true, false], counts.first),
  ...repeat<Capture>([false, true], counts.second),
];

// Capture counts and results recorded by the pre-2.0.0 sweep's last pass.
const RECORDED = [
  {
    captures: captures({both: 6, first: 10, second: 3}),
    name: 'skills and commands',
    total: 23.29,
    unseen: 4.29,
  },
  {
    captures: captures({both: 11, first: 6, second: 2}),
    name: 'hooks and CLI',
    total: 20,
    unseen: 1,
  },
  {
    captures: captures({both: 7, first: 4, second: 2}),
    name: 'scripts',
    total: 14,
    unseen: 1,
  },
] as const;

describe('the estimator against the recorded pass', () => {
  test.each(RECORDED)('$name', ({captures: rows, total, unseen}) => {
    expect(estimateStratum(rows)).toMatchObject({
      isStable: true,
      total,
      unseen,
    });
  });

  test('three judges over wiki and other docs, and over agents', () => {
    expect(
      estimateThreeJudges([
        ...repeat([true, true, true], 3),
        ...repeat([true, false, true], 8),
        ...repeat([false, false, true], 3),
        ...repeat([false, true, true], 5),
      ])
    ).toMatchObject({isStable: true, total: 19.6, unseen: 0.6});
    expect(
      estimateThreeJudges([
        ...repeat([true, false, true], 2),
        ...repeat([true, false, false], 2),
      ])
    ).toMatchObject({isStable: false, total: 2.67, unseen: 0});
  });

  test('the stable strata sum to 9.72, below the bar of 10', () => {
    const summary = summarizeEstimate({
      agents: {isStable: false, unseen: 0},
      concepts: {isStable: true, unseen: 2},
      docs: {isStable: true, unseen: 0.6},
      hooks: {isStable: true, unseen: 1},
      rules: {isStable: true, unseen: 0.83},
      scripts: {isStable: true, unseen: 1},
      skills: {isStable: true, unseen: 4.29},
    });

    expect(summary).toStrictEqual({
      isBelowBar: true,
      unseen: 9.72,
      unstable: ['agents'],
    });
  });
});

test('a second look at a sample scales its recall to the unsampled claims', () => {
  // The sample: both caught 8, the second judge alone caught 2, so the first
  // judge caught 9/11 with the +1 correction. Outside it the first judge alone
  // found 18, which is 22 at that rate.
  const result = estimateStratum([
    ...captures({both: 8, first: 0, second: 2}),
    ...repeat<Capture>([true, null], 18),
  ]);

  expect(result).toMatchObject({isStable: true, recall: 0.818, unseen: 4});
});

test('a sample with fewer than two shared catches is unstable', () => {
  expect(
    estimateStratum(captures({both: 1, first: 3, second: 2})).isStable
  ).toBe(false);
});

test('the bootstrap interval brackets the point estimate', () => {
  const files = RECORDED.flatMap(({captures: rows, name}) =>
    rows.map((row, index) => ({
      captures: [row],
      path: `${name}-${index}`,
      stratum: name,
    }))
  );
  const interval = bootstrapUnseen(files, {draws: 2000, seed: 1});

  expect(interval.p05).toBeLessThan(6.29);
  expect(interval.p95).toBeGreaterThan(6.29);
});
