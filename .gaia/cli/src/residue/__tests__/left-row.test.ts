import {describe, expect, test} from 'vitest';
import {leftRowLines, lookRowFailureMode} from '../left-row.js';
import type {LeftRow, RowLinks} from '../left-row.js';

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

const readBack = (
  fields: Partial<LeftRow>,
  links?: RowLinks
): string | undefined =>
  lookRowFailureMode(flatten(leftRowLines(row(fields), links)));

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

describe('an impact that ends in a code span', () => {
  test.each([[[3]], [[]]])('reads back whole with lines %j', (lines) => {
    const flat = flatten(
      leftRowLines(row({impact: 'The call throws in `parse()`', lines}))
    );

    expect(lookRowFailureMode(flat)).toBe(
      'The id is read before it is set. Impact: The call throws in `parse()`. Suggested fix: guard `id`.'
    );
  });
});

test.each(['Critical', 'Major', 'Minor'])(
  'a %s row folds its details, links its line comment and reads back whole',
  (severity) => {
    const lines = leftRowLines(
      row({
        impact: 'It throws.',
        lines: [3],
        note: 'Not double-checked',
        question: 'which wins',
        requirement: 'Keep it.',
        severity,
        summary:
          'The id is read before it is set. A rerun hides it. Fix: guard `id`',
      }),
      {
        commentUrl: () => 'https://github.com/o/r/pull/1#discussion_r2',
        head: 'abc',
        linkedFile: () => undefined,
        repositoryUrl: 'https://github.com/o/r',
      }
    );

    expect(lines[0]).toContain(
      ' · [Line comment](https://github.com/o/r/pull/1#discussion_r2) · Unsettled: which wins.'
    );
    expect(lines[1]).toBe(
      '  <details><summary>Impact and suggested fix</summary>'
    );
    expect(lines.at(-1)).toBe('  </details>');
    expect(lookRowFailureMode(flatten(lines))).toBe(
      'The id is read before it is set. Unsettled: which wins. Rest of the problem: A rerun hides it. Requirement: "Keep it." Impact: It throws. Suggested fix: guard `id`.'
    );
  }
);

describe('a linked title', () => {
  const links = {
    head: 'abc',
    linkedFile: (file: string) => file,
    repositoryUrl: 'https://github.com/o/r',
  };

  test.each([
    [
      'keeps a code span as written',
      'Reads `rows[0]` with regex `\\d+`.',
      'Reads `rows[0]` with regex `\\d+`.',
    ],
    [
      'keeps a link shape inside a code span as written',
      'The text `[x](y)` ends it.',
      'The text `[x](y)` ends it.',
    ],
    [
      'keeps a span fenced by two backticks as written',
      'Reads ``a`[0]`` first.',
      'Reads ``a`[0]`` first.',
    ],
    [
      'escapes brackets and backslashes outside a code span',
      String.raw`Reads rows[0] and \d.`,
      String.raw`Reads rows\[0\] and \\d.`,
    ],
    [
      'escapes a backtick that opens no span, so none starts past the title',
      'Drops a lone ` mark [here].',
      String.raw`Drops a lone \` mark \[here\].`,
    ],
  ])('%s', (_case, summary, shown) => {
    const [head = ''] = leftRowLines(
      row({lines: [3], question: 'is `x` right', summary}),
      links
    );

    expect(head).toContain(
      ` · [${shown}](https://github.com/o/r/blob/abc/src/a.ts#L3)<br>`
    );
    expect(
      lookRowFailureMode(
        flatten(leftRowLines(row({lines: [3], summary}), links))
      )?.split(' Impact: ', 1)[0]
    ).toBe(summary);
  });
});

describe('an unlinked title', () => {
  test.each([
    ['opens with a wikilink', '[[Audit Driver]] names a removed section.'],
    ['opens with a link', '[Audit Driver](a.md) names a removed section.'],
    ['holds an escape', String.raw`Reads \d and rows[0].`],
  ])('that %s reads back whole', (_case, summary) => {
    const read = lookRowFailureMode(
      flatten(
        leftRowLines(
          row({impact: 'See [the page](x.md).', summary, tag: 'Edge case'})
        )
      )
    );

    expect(read).toBe(
      `${summary} Impact: See [the page](x.md). Suggested fix: not given by the review.`
    );
  });

  test('that names a line-break tag reads back with the words after it', () => {
    expect(
      lookRowFailureMode(
        flatten(leftRowLines(row({summary: 'The `<br>` in a row is dropped.'})))
      )
    ).toMatch(/^The `< br>` in a row is dropped\. Impact: /);
  });
});

describe('text that holds the markup a row is read by', () => {
  test('a question that holds the label separator reads back whole, beside a note', () => {
    expect(
      readBack({
        note: 'Not double-checked',
        question: 'should it use A · B or C',
        summary: 'It breaks.',
        tag: 'Edge case',
      })
    ).toMatch(/^It breaks\. Unsettled: should it use A · B or C\. Impact: /);
  });

  test.each(['**Impact:**', '**Suggested fix:**'])(
    'a title, impact and fix that quote %s read back whole',
    (label) => {
      const shown = label.replace(':**', '**:');

      expect(
        readBack({
          impact: `The ${label} field is lost.`,
          summary: `It drops ${label} here. Fix: add a ${label} field.`,
        })
      ).toBe(
        `It drops ${shown} here. Impact: The ${shown} field is lost. Suggested fix: add a ${shown} field.`
      );
    }
  );

  test.each([undefined, 'Edge case'])(
    'a plain title that opens with a scrubbed reference is no link, with tag %s',
    (tag) => {
      const lines = leftRowLines(
        row({
          summary: 'SCRUBBED is cited. Fix: see [the rule](https://x.test/a).',
          ...(tag === undefined ? {} : {tag}),
        })
      ).map((line) => line.replace('SCRUBBED', '[local path]'));

      expect(lookRowFailureMode(flatten(lines))).toBe(
        '[local path] is cited. Impact: not given by the review. Suggested fix: see [the rule](https://x.test/a).'
      );
    }
  );
});

describe('what a title links to', () => {
  const links = {
    head: 'abc',
    linkedFile: (file: string) => file,
    repositoryUrl: 'https://github.com/o/r',
  };

  test('a line-less accept beside a real line keeps the link and names the real line', () => {
    const text = leftRowLines(row({lines: [0, 12]}), links).join('\n');

    expect(text).toContain('/blob/abc/src/a.ts#L12)');
    expect(text).toContain('  `src/a.ts:12`');
  });

  test.each(['PR body', '/srv/a.ts', '.notebook/a.md', '.gaia/local/a.json'])(
    'a finding on %s links nowhere, since the repository holds no such file',
    (file) => {
      const text = leftRowLines(row({file, lines: [3]}), links).join('\n');

      expect(text).not.toContain('/blob/');
      expect(text).toContain(`\`${file}:3\``);
    }
  );
});

const LEFT_OUT_NOTE = / \[\.{3} \d+ characters left out \.{3}\] /;

const CUT_LINKS = {
  cut: 'left',
  head: 'abc',
  linkedFile: () => undefined,
  repositoryUrl: 'https://github.com/o/r',
} as const;

const impactOf = (
  impact: string,
  severity = 'Major',
  links?: RowLinks
): string =>
  leftRowLines(row({impact, severity}), links)
    .find((line) => line.startsWith('  **Impact:** '))
    ?.slice('  **Impact:** '.length) ?? '';

describe('a long impact', () => {
  test('stays whole in a body that fits', () => {
    const impact = 'a'.repeat(20_000);

    expect(impactOf(impact)).toBe(impact);
  });

  test.each(['Major', 'Minor'])(
    'of a %s, once cut, keeps its start and its end around a note, and reads back with its fix',
    (severity) => {
      const impact = `FIRST ${'word '.repeat(20_000)}LAST`;
      const shown = impactOf(impact, severity, CUT_LINKS);

      expect(shown).toMatch(LEFT_OUT_NOTE);
      expect(shown.startsWith('FIRST word ')).toBe(true);
      expect(shown.endsWith(' word LAST')).toBe(true);
      expect(shown.length).toBeLessThan(260);
      expect(readBack({impact, severity}, CUT_LINKS)).toBe(
        `The id is read before it is set. Impact: ${shown}. Suggested fix: guard \`id\`.`
      );
    }
  );

  // Each fence is the whole of what stands between the text and the note.
  test.each([
    ['one backtick', '`', 'c'],
    ['two backticks around a single one', '``', 'c`c '],
  ])(
    'closes a code span fenced by %s before the note and opens it again after',
    (_case, fence, code) => {
      const [head = '', tail = ''] = impactOf(
        `${fence}${code.repeat(3000)}${fence}`,
        'Major',
        CUT_LINKS
      ).split(LEFT_OUT_NOTE);

      expect(head.endsWith(` ${fence}`)).toBe(true);
      expect(tail.startsWith(`${fence} `)).toBe(true);
      expect(tail.endsWith(fence)).toBe(true);
    }
  );

  test('sees a code span that follows an escaped backtick', () => {
    const [head = '', tail = ''] = impactOf(
      `\\\`\`${'c'.repeat(9000)}\` and \`<i>\``,
      'Major',
      CUT_LINKS
    ).split(LEFT_OUT_NOTE);

    expect(head.endsWith('c `')).toBe(true);
    expect(tail.startsWith('` c')).toBe(true);
    expect(tail.endsWith('` and `<i>`')).toBe(true);
  });

  test('shows a tag as text, since its other half may be cut away', () => {
    const shown = impactOf(
      `<b>${'a'.repeat(9000)}</b> in \`<i>\``,
      'Major',
      CUT_LINKS
    );

    expect(shown.startsWith('&lt;b>a')).toBe(true);
    expect(shown.endsWith('a&lt;/b> in `<i>`')).toBe(true);
  });

  test.each([
    ['an escape', String.raw`\*`],
    ['an entity', '&lt;'],
    ['a surrogate pair', '😀'],
    ['a run of backticks', '``'],
  ])('is never cut inside %s', (_case, part) => {
    // Either cut falls one character into the part.
    const edge = 79;
    const [head, tail] = impactOf(
      `${'a'.repeat(edge)}${part}${'b'.repeat(5000)}${part}${'c'.repeat(edge)}`,
      'Major',
      CUT_LINKS
    ).split(LEFT_OUT_NOTE);

    expect(head).toBe('a'.repeat(edge));
    expect(tail).toBe('c'.repeat(edge));
  });
});
