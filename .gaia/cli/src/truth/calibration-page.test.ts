import {expect, test} from 'vitest';
import {pickSpread} from './calibration-page.js';
import type {SettledWording} from './settle.js';

const wording = (
  id: string,
  kind: SettledWording['kind'],
  path: string
): SettledWording => ({
  check: {facts: [], id, loss: '', reason: '', verdict: 'keep'},
  id,
  kind,
  line: 1,
  new: 'b',
  old: 'a',
  path,
  why: '',
});

const ids = (rows: readonly SettledWording[]): string[] =>
  rows.map(({id}) => id);

test('the picks spread over the kinds first and the files next', () => {
  const pool = [
    wording('1', 'shorter', 'a.md'),
    wording('2', 'shorter', 'a.md'),
    wording('3', 'shorter', 'b.md'),
    wording('4', 'misused-word', 'a.md'),
    wording('5', 'leading-word', 'a.md'),
  ];

  expect(ids(pickSpread(pool, [], 4))).toStrictEqual(['1', '4', '5', '3']);
  // What was shown before counts towards the spread.
  expect(ids(pickSpread(pool.slice(1), pool.slice(0, 1), 1))).toStrictEqual([
    '4',
  ]);
  expect(pickSpread(pool, [], 9)).toHaveLength(5);
});
