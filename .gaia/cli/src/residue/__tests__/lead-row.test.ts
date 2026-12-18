import {describe, expect, test} from 'vitest';
import {leadRowLines} from '../leftovers.js';

describe('a row lead', () => {
  test.each([
    ['an inch mark', 'The panel is 13" wide. Its "label" is "cut".'],
    ['an unfenced pattern', 'The match /a"b/ misses. The next "one" is fine.'],
    ['a bare mark', 'A " mark ends it. The next " mark does too.'],
    ['a word', 'The "foo mark. The next (") stays.'],
    ['a word before a flag', 'Opens "foo and stops. Then "--flag" is read.'],
    ['a bracketed mark', 'It drops the mark ("). The next (") stays.'],
    ['a mark in single quotes', `It splits on '"'. The next '"' stays.`],
    ['a mark between slashes', 'It matches /"/. The next /"/ stays.'],
    [
      'a later inch mark',
      'The title "Save is cut. The 13" panel overflows. Then more.',
    ],
  ])(
    'ends at the first sentence when %s leaves a quote unpaired',
    (_case, summary) => {
      const [row] = leadRowLines({
        head: '-',
        isFolded: false,
        summary,
        tail: '',
      });

      expect(row).toBe(`- ${summary.split('. ', 1)[0]}.`);
    }
  );

  test.each([
    ['after an equals sign', 'Sets title="Save. Continue" on it. Then more.'],
    ['opening on a dot', 'Reads ".gaia/x. Next" twice. Then more.'],
    ['closing on a space', 'Prints "Done. Next: " before it. Then more.'],
    ['of punctuation only', 'Splits on ". " and drops the tail. Then more.'],
    ['after a slash', 'Reads a/"b. c"/d twice. Then more.'],
    [
      'before an apostrophe',
      'The "Save. Continue"\'s label is cut. Then more.',
    ],
  ])('never ends inside a quoted span %s', (_case, summary) => {
    const [row] = leadRowLines({head: '-', isFolded: false, summary, tail: ''});

    expect(row).toBe(`- ${summary.slice(0, summary.indexOf(' Then'))}`);
  });

  // The price of never pairing a quote with a later inch mark.
  test('ends inside a quoted span that finishes on a digit', () => {
    const [row] = leadRowLines({
      head: '-',
      isFolded: false,
      summary: 'Prints "Done. Step 2" before it exits. Then more.',
      tail: '',
    });

    expect(row).toBe('- Prints "Done.');
  });

  test('never ends inside a quoted span that finishes on a letter', () => {
    const [row] = leadRowLines({
      head: '-',
      isFolded: false,
      summary: 'It says "stop. now" twice. Then more.',
      tail: '',
    });

    expect(row).toBe('- It says "stop. now" twice.');
  });
});
