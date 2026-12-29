import {expect, test} from 'vitest';
import {elapsedSeconds} from '../audit-in-root.js';

test('a run whose clock stepped back records zero seconds', () => {
  expect(elapsedSeconds(10_000, 4000)).toBe(0);
  expect(elapsedSeconds(1000, 4400)).toBe(3);
});
