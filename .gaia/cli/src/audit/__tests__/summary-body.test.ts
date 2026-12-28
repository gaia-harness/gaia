/** The summary as GitHub gets it: held to the size limit with every row kept, and whole in the audit folder. */
import {describe, expect, test} from 'vitest';
import {BODY_LIMIT} from '../comment-fit.js';
import {FINDING_LINE_PREFIX} from '../comment.js';
import type {Finding} from '../state.js';
import {summaryBody} from '../summary-body.js';
import {finding} from './comment-fixtures.js';
import {fakeEffects} from './fake-effects.js';
import {contextFor, FOLDER, summary} from './publish-world.js';

const LINKS = {
  head: 'a'.repeat(40),
  linkedFile: (): undefined => undefined,
  repositoryUrl: 'https://github.com/o/r',
};

// `count` findings, each with a fix of `characters`, which a row shortens only at the last cut.
const raised = (
  outcome: Finding['outcome'],
  count: number,
  characters: number
): Finding[] =>
  Array.from({length: count}, (_, index) =>
    finding({
      id: `${outcome}#${index}`,
      line: index + 1,
      outcome,
      summary: `Problem ${outcome} ${index}. Fix: ${outcome} ${'x'.repeat(characters)}`,
    })
  );

const published = (findings: Finding[]) => {
  const effects = fakeEffects();
  const {text} = summaryBody(
    contextFor(effects),
    summary({findings, links: LINKS, verdict: 'parked'}),
    {commentOf: () => undefined, steps: []}
  );

  return {effects, text};
};

const count = (text: string, part: string): number =>
  text.split(part).length - 1;

// subset of .gaia/cli/src/audit/state.ts#findingOutcomes
const KINDS = ['fixed', 'refuted', 'recorded'] as const;

describe('a body over the limit', () => {
  test.each([
    ['nothing while it fits', 1000, [10, 10, 10], ''],
    [
      'the details of fixed findings first',
      2600,
      [0, 10, 10],
      'the details of the fixed findings are left out',
    ],
    [
      'then those of refuted ones',
      5000,
      [0, 0, 10],
      'the details of the fixed and refuted findings are left out',
    ],
    [
      'and last shortens those of the findings left',
      8000,
      [0, 0, 0],
      'and those of the others are shortened',
    ],
  ])('loses %s, and never a row', (_case, characters, whole, said) => {
    const {effects, text} = published(
      KINDS.flatMap((outcome) => raised(outcome, 10, characters))
    );

    expect(text.length).toBeLessThanOrEqual(BODY_LIMIT);
    expect(
      KINDS.map((outcome) =>
        count(text, `${outcome} ${'x'.repeat(characters)}`)
      )
    ).toEqual(whole);
    expect(text).toContain(said);

    for (const outcome of KINDS) {
      expect(count(text, `· Problem ${outcome}`)).toBe(10);
    }

    expect(count(text, FINDING_LINE_PREFIX)).toBe(30);
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toBe(text);

    const full = effects.files.get(`${FOLDER}/pr-comment-full.md`);

    expect(full === undefined).toBe(said === '');
    expect(count(full ?? text, 'x'.repeat(characters))).toBe(30);
  });

  test('fails when its rows alone do not fit', () => {
    expect(() => published(raised('recorded', 600, 10))).toThrow(
      'over the size limit'
    );
  });
});
