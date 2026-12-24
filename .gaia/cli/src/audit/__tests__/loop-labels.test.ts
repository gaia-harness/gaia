import {describe, expect, test} from 'vitest';
import {elapsedSeconds} from '../audit-in-root.js';
import {auditLabel} from '../comment-format.js';
import {offeredFields} from '../comment-offer.js';
import {summary} from './comment-fixtures.js';

describe('how a loop run is labelled', () => {
  test('a loop run records its reason as loop, never a specialist offer', () => {
    expect(offeredFields(summary({route: 'loop'}))).toBe(
      'offered=no reasons=loop'
    );
  });

  test('a loop run that stopped before routing is labelled loop', () => {
    const stopped = summary({isLoopRequested: true, route: 'none'});

    expect(auditLabel(stopped)).toBe('loop');
    expect(auditLabel(summary({route: 'none'}))).toBe('default');
  });
});

describe('how a loop run is recorded', () => {
  test('a run whose clock stepped back records zero seconds', () => {
    expect(elapsedSeconds(10_000, 4000)).toBe(0);
    expect(elapsedSeconds(1000, 4400)).toBe(3);
  });
});
