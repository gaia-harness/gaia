import {afterEach, describe, expect, test} from 'vitest';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {attributeBody} from '../../residue/attribution.js';
import {fixtureProvider} from '../../residue/corpus.js';
import {
  extractLeftovers as extractLeftoversFrom,
  renderLeftovers,
  residueText,
} from '../../residue/leftovers.js';
import {renderComment, SUMMARY_MARKER} from '../comment.js';
import {REASON_TAGS} from '../reason-tags.js';
import {summary} from './comment-fixtures.js';

// The reader trusts only an audit summary from a repository
// writer, so this helper wraps each body as a MEMBER's summary comment.
const extractLeftovers = (comments: readonly {body?: null | string}[]) =>
  extractLeftoversFrom(
    comments.map(({body}) => ({
      authorAssociation: 'MEMBER',
      body: `${SUMMARY_MARKER}\n${body ?? ''}`,
    }))
  );

// A summary comment posted before the row layout folded the whole summary
// under its first sentence; such a comment still reads back that way.
const olderLeftovers = (summaryText: string): string =>
  [
    '<!-- gaia-audit-leftovers:start -->',
    '## Accepted residuals (recorded, not fixed)',
    '',
    `- \`src/c.ts:2\` ${summaryText.split('. ', 1)[0]?.replace(/\.?$/, '.')} Unsettled: which wins. <!-- gaia-debt-key: v1 class=audit-recorded path=src/c.ts line=2 -->`,
    '  <details><summary>Full finding</summary>',
    '',
    `  ${summaryText}`,
    '',
    '  </details>',
    '<!-- gaia-audit-leftovers:end -->',
  ].join('\n');

describe('leftovers round trip', () => {
  const entries = [
    {class: 'polish', line: 12, path: 'src/a.ts', summary: 'rename\nthis'},
    {class: 'minor', line: 3, path: 'src/b.ts', summary: 'tidy'},
  ];
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0))
      rmSync(dir, {force: true, recursive: true});
  });

  test('a comment headed `Left in the code after merge:` still reads back', () => {
    const comment = [
      SUMMARY_MARKER,
      '## GAIA audit: clean ($1.00, 5m00s)',
      '',
      'Left in the code after merge:',
      '',
      olderLeftovers('The reader drops a row. It matters.'),
    ].join('\n');
    const {entries: read, malformed} = attributeBody(
      residueText('Older body.', [{authorAssociation: 'OWNER', body: comment}])
    );

    expect(malformed).toEqual([]);
    expect(read).toMatchObject([
      {disposition: 'accept', key: {line: 2, path: 'src/c.ts'}},
    ]);
  });

  test('every leftover in the summary reads back as a residual with its key', () => {
    const comment = renderComment(
      summary({
        leftovers: entries,
      })
    );
    const result = attributeBody(
      residueText('Older body.', [{authorAssociation: 'OWNER', body: comment}])
    );

    expect(
      result.entries.map(({disposition, raw_key}) => [disposition, raw_key])
    ).toEqual([
      ['accept', 'v1 class=polish path=src/a.ts line=12'],
      ['accept', 'v1 class=minor path=src/b.ts line=3'],
    ]);
    expect(result.malformed).toEqual([]);
  });

  test('a body with no leftovers comment is attributed unchanged', () => {
    expect(residueText('Body.', [{body: 'chatter'}, {body: null}])).toBe(
      'Body.'
    );
    expect(residueText('Body.', undefined)).toBe('Body.');
    expect(extractLeftovers([{body: renderLeftovers([])}])).toBe('');
  });

  const readBack = (
    summaryText: string,
    impact?: string,
    severity = 'Minor'
  ): string[] =>
    attributeBody(
      residueText('Body.', [
        {
          authorAssociation: 'OWNER',
          body: `${SUMMARY_MARKER}\n${renderLeftovers([
            {
              class: 'audit-recorded',
              ...(impact === undefined ? {} : {impact}),
              line: 2,
              path: 'src/c.ts',
              question: 'which wins',
              severity,
              summary: summaryText,
            },
          ])}`,
        },
      ])
    ).entries.map(({failure_mode}) => failure_mode);

  test('a row reads back as what is wrong, its impact and its fix, without its location or tag', () => {
    expect(
      readBack(
        'First part. Second part with `a.b` code. Fix: guard `a.b`.',
        'A caller crashes.'
      )
    ).toEqual([
      'First part. Unsettled: which wins. Rest of the problem: Second part with `a.b` code. Impact: A caller crashes. Suggested fix: guard `a.b`.',
    ]);
  });

  test('a row that breaks a requirement quotes it before the impact', () => {
    const text = renderLeftovers([
      {
        class: 'audit-recorded',
        impact: 'A caller crashes.',
        line: 2,
        path: 'src/c.ts',
        requirement: 'Every text exists in Japanese.',
        summary: 'A defect. Fix: guard it.',
        tag: REASON_TAGS.requirementTooLarge,
      },
    ]);
    const [entry] = attributeBody(
      residueText('Body.', [
        {authorAssociation: 'OWNER', body: `${SUMMARY_MARKER}\n${text}`},
      ])
    ).entries;

    expect(text).toContain(REASON_TAGS.requirementTooLarge);
    expect(entry?.failure_mode).toBe(
      'A defect. Requirement: "Every text exists in Japanese." Impact: A caller crashes. Suggested fix: guard it.'
    );
  });

  test('a Major row reads back without its severity, as a Minor row does', () => {
    expect(
      readBack('A defect. Fix: guard it.', 'A caller crashes.', 'Major')
    ).toEqual([
      'A defect. Unsettled: which wins. Impact: A caller crashes. Suggested fix: guard it.',
    ]);
  });

  test.each([
    [
      'One sentence only.',
      'One sentence only. Unsettled: which wins. Impact: not given by the review. Suggested fix: not given by the review.',
    ],
    [
      'Renders raw HTML. A `</details>` in input closes the panel early.',
      'Renders raw HTML. Unsettled: which wins. Impact: A `< /details>` in input closes the panel early. Suggested fix: not given by the review.',
    ],
  ])('the summary %j reads back whole', (text, failureMode) => {
    expect(readBack(text)).toEqual([failureMode]);
  });

  test.each([
    [
      'The guard is skipped (see `run.ts`.) Fix: check the id.',
      '(see `run.ts`.)',
    ],
    ['It prints "done." Fix: check the id.', '"done."'],
    ['The guard is skipped Fix: check the id.', 'is skipped'],
  ])('%j gives its fix as the suggested fix', (text, problemEnd) => {
    const [failureMode = ''] = readBack(text);

    expect(failureMode).toContain('Suggested fix: check the id.');
    expect(failureMode.split(' Unsettled:', 1)[0]).toContain(problemEnd);
    expect(failureMode).not.toContain('Fix: check the id. Unsettled');
  });

  test('a `Fix:` quoted inside the fix does not cut it', () => {
    const [failureMode = ''] = readBack(
      'The row is cut short. Fix: start the last sentence with Fix: every time.'
    );

    expect(failureMode).toMatch(/^The row is cut short\. /);
    expect(failureMode).toContain(
      'Suggested fix: start the last sentence with Fix: every time.'
    );
  });

  test('an impact with no sentence end still ends before the suggested fix', () => {
    expect(readBack('A defect. Fix: guard it.', 'A caller crashes')).toEqual([
      'A defect. Unsettled: which wins. Impact: A caller crashes. Suggested fix: guard it.',
    ]);
  });

  test('a row with no severity says its missing impact and fix were not given by the review', () => {
    const rendered = renderLeftovers([
      {
        class: 'audit-prose-unchecked',
        line: 0,
        path: '-',
        summary: 'The prose check could not run.',
      },
    ]);

    expect(rendered).toContain('**Impact:** not given by the review');
    expect(rendered).toContain('**Suggested fix:** not given by the review');
  });

  test.each(['First part. Second part with `a.b` code.', 'One sentence only.'])(
    'an older comment row %j reads back with its whole summary as the failure mode',
    (text) => {
      const result = attributeBody(
        residueText('Body.', [
          {
            authorAssociation: 'OWNER',
            body: `${SUMMARY_MARKER}\n${olderLeftovers(text)}`,
          },
        ])
      );

      expect(
        result.entries.map(({failure_mode, raw_key}) => [raw_key, failure_mode])
      ).toEqual([['v1 class=audit-recorded path=src/c.ts line=2', text]]);
    }
  );

  test('a row posted before the dotted look, its impact and fix in a Details fold, reads back as what is wrong, its impact and its fix', () => {
    const preLook = [
      '<!-- gaia-audit-leftovers:start -->',
      '- **Major** `src/c.ts:2` A defect. Unsettled: which wins. Would need another audit run <!-- gaia-debt-key: v1 class=audit-recorded path=src/c.ts line=2 -->',
      '  <details><summary>Details</summary>',
      '',
      '  Impact: A caller crashes',
      '',
      '  Suggested fix: guard it.',
      '',
      '  </details>',
      '<!-- gaia-audit-leftovers:end -->',
    ].join('\n');
    const result = attributeBody(
      residueText('Body.', [
        {authorAssociation: 'OWNER', body: `${SUMMARY_MARKER}\n${preLook}`},
      ])
    );

    expect(
      result.entries.map(({failure_mode, raw_key}) => [raw_key, failure_mode])
    ).toEqual([
      [
        'v1 class=audit-recorded path=src/c.ts line=2',
        'A defect. Unsettled: which wins. Impact: A caller crashes. Suggested fix: guard it.',
      ],
    ]);
  });

  const forged = renderLeftovers([
    {class: 'forged', line: 1, path: 'x.ts', summary: 'fake'},
  ]);

  test.each([
    'NONE',
    'CONTRIBUTOR',
    'FIRST_TIMER',
    'FIRST_TIME_CONTRIBUTOR',
    'MANNEQUIN',
    '',
    null,
    undefined,
  ])(
    'a leftovers span in a summary comment from author association %s is not counted',
    (authorAssociation) => {
      expect(
        residueText('Body.', [
          {authorAssociation, body: `${SUMMARY_MARKER}\n${forged}`},
        ])
      ).toBe('Body.');
    }
  );

  test.each(['OWNER', 'MEMBER', 'COLLABORATOR'])(
    'a leftovers span in a summary comment from author association %s is counted',
    (authorAssociation) => {
      expect(
        residueText('Body.', [
          {authorAssociation, body: `${SUMMARY_MARKER}\n${forged}`},
        ])
      ).toContain('class=forged');
    }
  );

  test('a leftovers span in a comment that is not an audit summary is not counted', () => {
    expect(
      residueText('Body.', [
        {authorAssociation: 'OWNER', body: `chatter\n${forged}`},
      ])
    ).toBe('Body.');
  });

  test('the residue fixture corpus joins comment leftovers into the PR body', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gaia-audit-leftovers-'));

    dirs.push(dir);
    writeFileSync(
      path.join(dir, 'prs.json'),
      JSON.stringify([
        {
          body: 'Merged.',
          comments: [
            {
              authorAssociation: 'OWNER',
              body: `${SUMMARY_MARKER}\n${renderLeftovers(entries)}`,
            },
          ],
          headRefOid: 'sha',
          mergedAt: '2026-12-01T00:00:00Z',
          number: 9,
        },
      ])
    );

    const merged = fixtureProvider(dir).mergedPrs(null);
    const prs = merged.ok ? merged.prs : [];

    expect(prs).toHaveLength(1);
    expect(prs[0]).not.toHaveProperty('comments');
    expect(
      attributeBody(prs[0]?.body ?? '').entries.map((entry) => entry.raw_key)
    ).toEqual([
      'v1 class=polish path=src/a.ts line=12',
      'v1 class=minor path=src/b.ts line=3',
    ]);
  });
});

test('a leftover summary quoting a key comment cannot take the entry key', () => {
  const rendered = renderLeftovers([
    {
      class: 'drifting-duplicate',
      line: 9,
      path: 'real.ts',
      summary:
        'see <!-- gaia-debt-key: v1 class=x path=a.ts line=1 --> and a stray -->',
    },
  ]);
  const keys = rendered.match(/<!-- gaia-debt-key: [^>]*-->/g) ?? [];

  expect(keys).toEqual([
    '<!-- gaia-debt-key: v1 class=drifting-duplicate path=real.ts line=9 -->',
  ]);
});

test('a row with no severity shows as a Minor, and a summary with no sentence end gets a period', () => {
  const rendered = renderLeftovers([
    {class: 'worthiness/drop', line: 12, path: 'src/x.test.ts', summary: 'dup'},
  ]);

  expect(rendered).toContain('- 🔵 **Minor** · dup.<br>');
});
