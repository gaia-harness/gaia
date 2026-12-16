import {describe, expect, test} from 'vitest';
import {auditLabel} from '../comment-format.js';
import {offerLines} from '../comment-offer.js';
import {elapsedSeconds} from '../index.js';
import {runRoute} from '../tier.js';
import {summary} from './comment-fixtures.js';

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
  test('a run asked with --loop takes the loop route, never the specialist one', () => {
    expect(runRoute({isLoop: true, isSpecialist: true})).toBe('loop');
    expect(runRoute({isLoop: false, isSpecialist: true})).toBe('specialist');
    expect(runRoute({isLoop: false, isSpecialist: false})).toBe('default');
  });

  test('a run whose clock stepped back records zero seconds', () => {
    expect(elapsedSeconds(10_000, 4000)).toBe(0);
    expect(elapsedSeconds(1000, 4400)).toBe(3);
  });
});
