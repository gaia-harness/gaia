import {describe, expect, test} from 'vitest';
import {
  FIX_COMMITTED_NOTHING,
  foldRepeats,
  NO_FIX_LANDED,
} from '../prose-repeats.js';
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
    file: 'wiki/dependencies/Zod.md',
    id: `${PROSE_SOURCE}#${id}`,
    line: 3,
    severity: 'Minor',
    summary: proseSummary({criterion, fix: `fix ${id}`, text: 'A new claim'}),
  }),
  outcome,
  raisedAt: 'c'.repeat(40),
  source: PROSE_SOURCE,
});

type Left = {criterion: string; note: string};

const FIX_LEFT_IT = 'prose check: recorded, its fix left it';
const UNTRIED = [NO_FIX_LANDED, FIX_COMMITTED_NOTHING].map(
  (why) => `prose check: recorded, ${why}`
);

const keptAfter = (left: Left, raised: string): string[] => {
  const context = flowContext(fakeEffects(), async () => {
    throw new Error('no model call');
  });
  const repeat = wording('2', raised, 'open');
  const entry = wording('1', left.criterion, 'recorded');

  context.state.findings = [{...entry, notes: [left.note]}, repeat];

  const kept = foldRepeats(context, [repeat]);

  // The run and the caller hold the same answer.
  expect(context.state.findings.includes(repeat)).toBe(kept.includes(repeat));

  return context.state.findings.map(({id}) => id);
};

const FIRST = `${PROSE_SOURCE}#1`;
const REPEAT = `${PROSE_SOURCE}#2`;

// The rule: a sentence raised again keeps one entry, the first when a fix had
// its try at it and the repeat when none had, unless the one dropped can park a
// run that the one kept would not.
describe('a wording finding raised again after the run recorded it', () => {
  test.each([
    ['truthful', 'truthful', [FIRST], [REPEAT]],
    ['truthful', 'accurate', [FIRST], [REPEAT]],
    ['truthful', 'brief', [FIRST], [FIRST, REPEAT]],
    ['consistent', 'truthful', [FIRST], [FIRST, REPEAT]],
    ['brief', 'truthful', [FIRST, REPEAT], [REPEAT]],
    ['no-op', 'consistent', [FIRST, REPEAT], [REPEAT]],
    ['truthful', 'consistent', [FIRST, REPEAT], [REPEAT]],
    ['(1) truthful)', '(1) truthful)', [FIRST], [REPEAT]],
    ['6) "consistent"', '6) consistent', [FIRST], [REPEAT]],
  ])(
    'recorded as %s, raised as %s: after a fix left it %j, with no fix landed %j',
    (criterion, raised, afterFix, untried) => {
      expect(keptAfter({criterion, note: FIX_LEFT_IT}, raised)).toEqual(
        afterFix
      );

      for (const note of UNTRIED) {
        expect(keptAfter({criterion, note}, raised)).toEqual(untried);
      }
    }
  );
});
