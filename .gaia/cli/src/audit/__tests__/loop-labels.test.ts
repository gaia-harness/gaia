import {describe, expect, test} from 'vitest';
import {measuredRunSchema} from '../../audit-floor/record-tapes.js';
import {elapsedSeconds} from '../audit-in-root.js';
import {auditLabel} from '../comment-format.js';
import {offerLines} from '../comment-offer.js';
import {summary} from './comment-fixtures.js';

const row = (route: string[]): unknown => ({
  base: 'b',
  end: '2026-12-01T00:00:00.000Z',
  fixes: [],
  head: 'h',
  n: 1,
  pr: 7,
  route,
  run: 'run-1',
  verdict: 'clean',
});

const routeOf = (route: string[]): string =>
  measuredRunSchema.parse(row(route)).route;

describe('how a loop run is labelled', () => {
  test('a loop run says it was asked for with --loop, not --specialist', () => {
    const lines = offerLines(summary({route: 'loop'}));

    expect(lines.join(' ')).toContain('`--loop`');
    expect(lines.join(' ')).not.toContain('--specialist');
  });

  test('a loop run that stopped before routing is labelled loop', () => {
    const stopped = summary({isLoopRequested: true, route: 'none'});

    expect(auditLabel(stopped)).toBe('loop');
    expect(auditLabel(summary({route: 'none'}))).toBe('default');
  });
});

describe('how a loop run is recorded', () => {
  test('a measured run on the loop route replays as a loop run, never a specialist one', () => {
    expect(routeOf(['loop'])).toBe('loop');
    expect(routeOf(['loop', 'specialist'])).toBe('loop');
    expect(routeOf(['specialist'])).toBe('specialist');
    expect(routeOf(['default'])).toBe('default');
  });

  test('a run whose clock stepped back records zero seconds', () => {
    expect(elapsedSeconds(10_000, 4000)).toBe(0);
    expect(elapsedSeconds(1000, 4400)).toBe(3);
  });
});
