import {describe, expect, test} from 'vitest';
import {foldRepeats} from '../prose-repeats.js';
import {proseSummary} from '../prose-summary.js';
import type {Finding} from '../state.js';
import {PROSE_SOURCE} from '../state.js';
import {finding} from './comment-fixtures.js';
import {fakeEffects} from './fake-effects.js';
import {flowContext} from './fix-world.js';

const wording = (
  id: string,
  criterion: string,
  outcome: Finding['outcome']
): Finding => ({
  ...finding({
    file: 'wiki/modules/Styles.md',
    id: `${PROSE_SOURCE}#${id}`,
    line: 3,
    severity: 'Minor',
    summary: proseSummary({criterion, fix: `fix ${id}`, text: 'A new claim'}),
  }),
  outcome,
  raisedAt: 'c'.repeat(40),
  source: PROSE_SOURCE,
});

const keptAfter = (left: string, raised: string): string[] => {
  const context = flowContext(fakeEffects(), async () => {
    throw new Error('no model call');
  });
  const repeat = wording('2', raised, 'open');

  context.state.findings = [wording('1', left, 'recorded'), repeat];

  const kept = foldRepeats(context, [repeat]);

  // The run and the caller hold the same answer.
  expect(context.state.findings.includes(repeat)).toBe(kept.includes(repeat));

  return kept.map(({id}) => id);
};

// The rule: a sentence raised again keeps its first entry, unless the repeat
// can park a run that the first entry would not.
describe('a wording finding raised again after a fix left it', () => {
  test.each([
    ['truthful', 'truthful'],
    ['truthful', 'accurate'],
    ['truthful', 'brief'],
    ['consistent', 'truthful'],
  ])('left as %s, raised as %s: keeps the first entry', (left, raised) => {
    expect(keptAfter(left, raised)).toEqual([]);
  });

  test.each([
    ['brief', 'truthful'],
    ['no-op', 'consistent'],
    ['truthful', 'consistent'],
  ])('left as %s, raised as %s: keeps both', (left, raised) => {
    expect(keptAfter(left, raised)).toEqual([`${PROSE_SOURCE}#2`]);
  });
});
