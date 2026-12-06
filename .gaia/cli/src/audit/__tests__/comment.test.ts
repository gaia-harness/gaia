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
import type {AuditSummary} from '../comment.js';
import {
  FINDINGS_END,
  FINDINGS_START,
  renderComment,
  renderFindingsBlock,
  SUMMARY_MARKER,
} from '../comment.js';
import type {Finding} from '../state.js';

const finding = (overrides: Partial<Finding> = {}): Finding => ({
  category: 'correctness',
  failureScenario: '',
  file: 'src/a.ts',
  id: 'F1',
  isSecurity: false,
  line: 4,
  notes: [],
  outcome: 'fixed',
  severity: 'Major',
  source: 'review',
  summary: 'a | pipe\nand newline',
  ...overrides,
});

const summary = (overrides: Partial<AuditSummary> = {}): AuditSummary => ({
  callCostsUsd: [1.25, 0.5],
  calls: [
    {
      cliCostUsd: 9,
      exitCode: 0,
      kind: 'review',
      model: 'opus',
      sessionId: 's1',
      step: 'review-1',
      usageByModel: {},
      wallSeconds: 75,
    },
    {
      cliCostUsd: 9,
      exitCode: 0,
      kind: 'distiller',
      model: 'sonnet',
      sessionId: 's2',
      step: 'distiller-1',
      usageByModel: {},
      wallSeconds: 5,
    },
  ],
  ciPreexisting: [],
  findings: [],
  head: 'a'.repeat(40),
  leftovers: [],
  oracles: '',
  reason: '',
  requirementQuestions: [],
  requirements: [{id: 'Q1', source: 'prompt', text: 'Keep the flag'}],
  route: 'full',
  routeReason: 'default',
  rulings: [],
  sources: {
    captureRows: 3,
    droppedRows: 0,
    issues: [7],
    sessions: 1,
    usedPrDescription: true,
  },
  tests: [],
  verdict: 'clean',
  wallSeconds: 125,
  ...overrides,
});

describe('renderComment', () => {
  test('starts with the marker and carries the verdict, requirements, sources and ledger-priced costs', () => {
    const text = renderComment(summary());

    expect(text.startsWith(`${SUMMARY_MARKER}\n## GAIA audit: clean\n`)).toBe(
      true
    );
    expect(text).toContain('- Q1 (prompt): Keep the flag');
    expect(text).toContain(
      'Sources: 3 captured rows from 1 sessions, issues #7, the PR description.'
    );
    expect(text).toContain(
      'Audit model cost $1.75, wall 2m05s, 2 model calls.'
    );
    expect(text).toContain('| review-1 | opus | $1.25 | 1m15s |');
  });

  test('a diverted security finding appears only as a count', () => {
    const text = renderComment(
      summary({
        findings: [
          finding(),
          finding({
            file: 'src/secret-path.ts',
            id: 'F2',
            isSecurity: true,
            summary: 'token leak detail',
          }),
        ],
      })
    );

    expect(text).toContain('Diverted security findings: 1.');
    expect(text).not.toContain('token leak detail');
    expect(text).not.toContain('secret-path');
    expect(text).toContain('<!-- gaia-audit-diverted: 1 -->');
  });

  test('a finding summary cannot break its table row', () => {
    expect(renderComment(summary({findings: [finding()]}))).toContain(
      [
        '| Major | `src/a.ts:4` |',
        String.raw`a \| pipe and newline`,
        '| review | fixed |',
      ].join(' ')
    );
  });

  test('with no sources read it says so', () => {
    expect(renderComment(summary({sources: undefined}))).toContain(
      'Sources: none read.'
    );
  });
});

test('renderFindingsBlock keys each visible finding on one line', () => {
  expect(
    renderFindingsBlock([finding({category: 'two words', line: undefined})])
  ).toBe(
    [
      FINDINGS_START,
      '<!-- gaia-audit-finding: v1 severity=Major outcome=fixed category=two-words path=src/a.ts line=0 -->',
      '<!-- gaia-audit-diverted: 0 -->',
      FINDINGS_END,
    ].join('\n')
  );
});

// The reader trusts only an audit summary comment from a repository
// writer, so this helper wraps each body as a MEMBER's summary comment.
const extractLeftovers = (comments: readonly {body?: null | string}[]) =>
  extractLeftoversFrom(
    comments.map(({body}) => ({
      authorAssociation: 'MEMBER',
      body: `${SUMMARY_MARKER}\n${body ?? ''}`,
    }))
  );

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

  test('every leftover in the comment reads back as an accepted residual with its key', () => {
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
    expect(extractLeftovers([{body: renderLeftovers([])}])).toContain('None.');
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
