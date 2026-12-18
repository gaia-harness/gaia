import {describe, expect, test} from 'vitest';
import {leadRowLines} from '../leftovers.js';

describe('a row lead', () => {
  test.each([
    ['an inch mark', 'The panel is 13" wide. Its "label" is "cut".'],
    ['an unfenced pattern', 'The match /a"b/ misses. The next "one" is fine.'],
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

  test('never ends inside a quoted span', () => {
    const [row] = leadRowLines({
      head: '-',
      isFolded: false,
      summary: 'It says "stop. now" twice. Then more.',
      tail: '',
    });

    expect(row).toBe('- It says "stop. now" twice.');
  });
});
