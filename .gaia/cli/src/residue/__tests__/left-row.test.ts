import {describe, expect, test} from 'vitest';
import {leftRowLines, lookRowFailureMode} from '../left-row.js';
import type {LeftRow} from '../left-row.js';

// The reader's input: the row with its bullet and HTML comments gone and its
// whitespace collapsed.
const flatten = (lines: readonly string[]): string =>
  lines
    .join(' ')
    .replace(/^- /, '')
    .replaceAll(/<!--.*?-->/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();

const row = (fields: Partial<LeftRow>): LeftRow => ({
  file: 'src/a.ts',
  lines: [],
  severity: 'Major',
  summary: 'The id is read before it is set. Fix: guard `id`',
  ...fields,
});

describe('a row whose finding names a file but no line', () => {
  test('shows the file, says there is no line to link to, and reads back with its fix whole', () => {
    const lines = leftRowLines(row({}));

    expect(lines).toContain('  `src/a.ts` · No line to link to.');
    expect(lookRowFailureMode(flatten(lines))).toBe(
      'The id is read before it is set. Impact: not given by the review. Suggested fix: guard `id`.'
    );
  });

  test('with no file either, keeps a fix that ends in a code span', () => {
    const lines = leftRowLines(row({file: ''}));

    expect(lines).toContain('  No line to link to.');
    expect(lookRowFailureMode(flatten(lines))).toContain(
      'Suggested fix: guard `id`.'
    );
  });
});

describe('a row title', () => {
  test.each([
    ['an inch mark', 'The panel is 13" wide. Its "label" is "cut".'],
    ['an unfenced pattern', 'The match /a"b/ misses. The next "one" is fine.'],
  ])(
    'ends at the first sentence when %s leaves a quote unpaired',
    (_case, summary) => {
      const [head = ''] = leftRowLines(row({lines: [3], summary}));
      const title = head.split(' · ', 2)[1] ?? '';

      expect(title.split('<br>', 1)[0]).toBe(`${summary.split('. ', 1)[0]}.`);
    }
  );
});
