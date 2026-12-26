import {expect, test} from 'vitest';
import {MINIMUM_CUT_PIECE_CODE_POINTS} from '../distiller-input.js';
import {withQuotedSources} from '../requirement-quotes.js';

const ACUTE = '\u0301';
const DOT_BELOW = '\u0323';
const CEDILLA = '\u0327';
const ARABIC_NUMBER_SIGN = '\u0600';
const NON_JOINER = '\u200C';
const JOINER = '\u200D';

// Long enough, with no whitespace, that the distiller input can cut after it.
const RUN = 'x'.repeat(MINIMUM_CUT_PIECE_CODE_POINTS);

/** The ids of the requirement kept when `quote` is checked against `prompt`. */
const keptFrom = (prompt: string, quote: string): string[] =>
  withQuotedSources([{id: 'Q1', quote, source: 'prompt', text: 'a'}], {
    context: {description: '', issues: []},
    readRepositoryFile: () => undefined,
    rows: [{kind: 'prompt', text: prompt} as never],
  }).kept.map(({id}) => id);

test.each([
  ['typed out of canonical order', [ACUTE], [DOT_BELOW]],
  ['typed in canonical order', [DOT_BELOW], [ACUTE]],
  ['out of order before the cut', [ACUTE, DOT_BELOW], [CEDILLA]],
  ['out of order after the cut', [ACUTE], [DOT_BELOW, CEDILLA]],
])(
  'a quote crossing a line cut between stacked marks is kept: %s',
  (_name, before, after) => {
    const start = `${RUN}e${before.join('')}`;
    const end = `${after.join('')} names as typed`;

    expect(keptFrom(`${start}${end}.`, `${start}\n${end}`)).toEqual(['Q1']);
  }
);

test.each([
  [
    'other marks',
    `${RUN}e${ACUTE}${DOT_BELOW} names as typed`,
    `${RUN}e${ACUTE} ${CEDILLA} names as typed`,
  ],
  [
    'another word after the cut',
    `${RUN}e${ACUTE}${DOT_BELOW} names as typed`,
    `${RUN}e${ACUTE} ${DOT_BELOW} dates as typed`,
  ],
  [
    'a mark the source lacks',
    `${RUN}e${ACUTE} names as typed`,
    `${RUN}e${ACUTE} ${DOT_BELOW} names as typed`,
  ],
  [
    'one mark fewer than the source',
    `${RUN}e${ACUTE}${DOT_BELOW}${CEDILLA} names as typed`,
    `${RUN}e${ACUTE} ${DOT_BELOW} names as typed`,
  ],
  [
    'a space where the input cannot cut its line',
    `ship e${ACUTE}${DOT_BELOW} names as typed`,
    `ship e${ACUTE} ${DOT_BELOW} names as typed`,
  ],
  [
    'an end inside a source word',
    `ship the ${RUN}e${ACUTE}${DOT_BELOW}less names`,
    `ship the ${RUN}e${ACUTE} ${DOT_BELOW}`,
  ],
  [
    'an end on the only mark of a letter inside a source word',
    `ship the ${RUN}e${ACUTE}less names`,
    `ship the ${RUN}e ${ACUTE}`,
  ],
  [
    'an end on a mark and a joiner inside a source word',
    `ship the ${RUN}e${ACUTE}${JOINER}less names`,
    `ship the ${RUN}e ${ACUTE}${JOINER}`,
  ],
  [
    'an end on a non-joiner alone inside a source word',
    `ship the ${RUN}e${NON_JOINER}less names`,
    `ship the ${RUN}e ${NON_JOINER}`,
  ],
])(
  'a quote with a space before a mark or format character is dropped: %s',
  (_name, prompt, quote) => {
    expect(keptFrom(prompt, quote)).toEqual([]);
  }
);

test.each([
  ['a mark', DOT_BELOW],
  ['a non-joiner', NON_JOINER],
])(
  'a quote that starts inside a source word, on %s, is dropped',
  (_name, split) => {
    const end = `${split}less names as typed`;

    expect(keptFrom(`${RUN}e${end}`, end)).toEqual([]);
  }
);

test.each([
  ['the end of a source word', `e${ACUTE}`, DOT_BELOW],
  ['an emoji cut before its variation selector', '\u2764', '\uFE0F'],
  ['punctuation that carries a mark', ')', ACUTE],
])('a quote may end on a mark after a cut: %s', (_name, before, after) => {
  const start = `ship the ${RUN}${before}`;

  expect(keptFrom(`${start}${after} names`, `${start}\n${after}`)).toEqual([
    'Q1',
  ]);
});

test.each([
  ['ends', 'the timeout must be 3.5 seconds', 'the timeout must be 3.'],
  ['starts', 'wait 1.5 seconds then retry', '.5 seconds then retry'],
])(
  'a quote that %s on punctuation inside a source number is dropped',
  (_name, prompt, quote) => {
    expect(keptFrom(prompt, quote)).toEqual([]);
  }
);

// Folding splits ≠ into = and a combining stroke.
test('a quote that ends between a symbol and its own mark is dropped', () => {
  expect(
    keptFrom('retry while the status ≠ 200', 'retry while the status =')
  ).toEqual([]);
});

// The number sign forms one grapheme cluster with the voiced kana after it,
// which composes, though the word ends between them.
const NUMBER_SIGN_PROMPT = `Go now ship total${ARABIC_NUMBER_SIGN}がく today.`;

test('a quote ends on a word that ends inside a composing grapheme cluster', () => {
  expect(
    keptFrom(NUMBER_SIGN_PROMPT, `now ship total${ARABIC_NUMBER_SIGN}`)
  ).toEqual(['Q1']);
});

test('a quote that ends before the last character of such a word is dropped', () => {
  expect(keptFrom(NUMBER_SIGN_PROMPT, 'now ship total')).toEqual([]);
});
