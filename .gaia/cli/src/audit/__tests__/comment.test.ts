import {describe, expect, test} from 'vitest';
import {
  FINDINGS_END,
  FINDINGS_START,
  renderComment,
  renderFindingsBlock,
  SUMMARY_MARKER,
} from '../comment.js';
import {finding, summary} from './comment-fixtures.js';

describe('renderComment', () => {
  test('a clean audit with no findings renders as the approved mockup', () => {
    expect(renderComment(summary())).toBe(
      [
        SUMMARY_MARKER,
        '## 🟢 GAIA Audit: Clean',
        '',
        'The audit fixed no problem. No residuals: nothing found was left unfixed.',
        '',
        '<!-- gaia-audit-leftovers:start -->',
        '<!-- gaia-audit-leftovers:end -->',
        '',
        '---',
        '',
        'Cost and time: $1.12, 4m10s',
        '',
        FINDINGS_START,
        `<!-- gaia-audit-run: v1 audit=default verdict=clean head=${'4e7beff99'.padEnd(40, '0')} offered=no reasons=none cost_usd=1.12 wall_seconds=250 calls=3 findings=0 -->`,
        '<!-- gaia-audit-diverted: 0 -->',
        FINDINGS_END,
        '',
      ].join('\n')
    );
  });

  test('a cost missing a price reads as a minimum, and the run line stays a number', () => {
    const text = renderComment(
      summary({
        pricedCalls: [
          {costUsd: 0.84, model: 'claude-opus-5-5'},
          {costUsd: 0, isMinimum: true, model: 'claude-unlisted-1'},
        ],
      })
    );

    expect(text).toContain('Cost and time: at least $0.84, 4m10s');
    expect(text).toContain(' cost_usd=0.84 ');
  });

  test('sources read to the end with no requirement say the audit judged the code alone', () => {
    const text = renderComment(
      summary({
        requirements: [],
        sources: {
          captureRows: 29,
          droppedRows: 0,
          issues: [7],
          sessions: 2,
          usedPrDescription: true,
        },
      })
    );

    expect(text).toContain(
      'No requirement found in 29 captured prompts, the PR description and 1 closing issue; the audit judged against the code alone.'
    );
    expect(text).not.toContain('Judged against');
  });

  test('closing issues read as context only are named on the exception line', () => {
    const text = renderComment(
      summary({
        sources: {
          captureRows: 12,
          contextOnlyIssues: [8, 9],
          droppedRows: 0,
          issues: [],
          sessions: 2,
          usedPrDescription: true,
        },
      })
    );

    expect(text).toContain(
      'Issues 8 and 9 were not used as requirements: their authors cannot write to this repository, or the audit could not check that.'
    );
  });

  test('closing references left unread are named on the exception line', () => {
    const text = renderComment(
      summary({
        sources: {
          captureRows: 12,
          droppedRows: 0,
          issues: [7],
          leftOutIssues: ['elsewhere/repo#50', '#8'],
          sessions: 2,
          usedPrDescription: true,
        },
      })
    );

    expect(text).toContain(
      'Issues elsewhere/repo#50 and #8 were not read: outside this repository, or the audit could not read them.'
    );
  });

  test('requirements dropped as context-only are counted, never reported as none found', () => {
    const text = renderComment(
      summary({
        requirements: [],
        sources: {
          captureRows: 12,
          contextOnlyDropped: 2,
          contextOnlyIssues: [8],
          droppedRows: 0,
          issues: [],
          sessions: 2,
          usedPrDescription: true,
        },
      })
    );

    expect(text).toContain(
      'No requirement kept from 12 captured prompts and the PR description; the audit judged against the code alone.'
    );
    expect(text).toContain(
      'the audit judged against the code alone. 2 requirements with a source or text the audit cannot trust were dropped.'
    );
    // The exception line names the issue; the warning does not repeat it.
    expect(text.match(/Issue #?8 /g)).toHaveLength(1);
  });

  test('requirements dropped with no context-only issue are still counted', () => {
    const text = renderComment(
      summary({
        requirements: [],
        sources: {
          captureRows: 12,
          contextOnlyDropped: 1,
          contextOnlyIssues: [],
          droppedRows: 0,
          issues: [],
          sessions: 2,
          usedPrDescription: true,
        },
      })
    );

    expect(text).toContain(
      'No requirement kept from 12 captured prompts and the PR description; the audit judged against the code alone.'
    );
    expect(text).toContain(
      '1 requirement with a source or text the audit cannot trust was dropped.'
    );
  });

  test('each requirement the quote check dropped is named with its reason, and an id outside the distiller form is not echoed', () => {
    const text = renderComment(
      summary({
        requirements: [],
        sources: {
          captureRows: 1,
          droppedRows: 0,
          issues: [],
          quoteDropped: [
            {id: 'Q2', reason: 'no quote'},
            {id: '**bold**', reason: 'quote not in its source'},
          ],
          sessions: 1,
          usedPrDescription: false,
        },
      })
    );

    expect(text).toContain(
      'Dropped by the quote check, which keeps a requirement only when it quotes its trusted source word for word and the quote passes the secret check: Q2 (no quote) and a requirement (quote not in its source).'
    );
    expect(text).not.toContain('**bold**');
  });

  test('a fired signal shows only in the hidden run line, and fixed findings get no row', () => {
    const text = renderComment(
      summary({
        findings: [
          finding(),
          finding({id: 'F2', line: 9, summary: 'the other fix'}),
        ],
        securityTests: [
          {file: 't/a.bats', status: 'passing', title: 'denies a'},
          {file: 't/b.bats', status: 'passing-after-fix', title: 'denies b'},
        ],
        specialistAuditSignal: {
          findingCounts: {critical: 0, major: 2, security: 0},
          firedPaths: ['a.sh', 'b.ts', 'c.md'],
          isFired: true,
          reasons: [],
        },
      })
    );

    expect(text).toContain('## 🟢 GAIA Audit: Clean\n');
    expect(text).not.toContain('src/a.ts:4`');
    expect(text).not.toContain('Specialist audit offered');
    expect(text).not.toContain('t/a.bats');
    expect(text).not.toContain('denies a');
    expect(text).not.toContain('the other fix');
    expect(text).toContain('offered=yes reasons=paths:3,major:2');
    expect(text).toContain(
      '<!-- gaia-audit-finding: v1 severity=Major outcome=fixed category=correctness source=review path=src/a.ts line=4 -->'
    );
  });

  test('a finding of the second PR review is listed under the PR review', () => {
    expect(
      renderComment(summary({findings: [finding({source: 'pr-review-whole'})]}))
    ).toContain(' source=pr-review ');
  });

  test('a specialist audit shows its own sections and names the flag', () => {
    const text = renderComment(
      summary({
        findings: [
          finding({challenger: 'stands'}),
          finding({id: 'F2', outcome: 'polish', severity: 'Minor'}),
        ],
        route: 'specialist',
        securityTests: [
          {file: 't/a.bats', status: 'held-out', title: 'refuses a quote'},
        ],
        specialistAuditSignal: undefined,
        testValue: {checked: 4, recorded: 1},
      })
    );

    expect(text).toContain('## 🟢 GAIA Audit: Clean\n');
    expect(text).not.toContain('Polish recorded');
    expect(text).toContain(
      'Tests: 1 security test fails after one code fix and was held out of the commit.'
    );
    expect(text).not.toContain('t/a.bats');
    expect(text).not.toContain('refuses a quote');
    expect(text).not.toContain('Test value check:');
    expect(text).toMatch(
      /audit=specialist verdict=clean head=\w+ offered=asked reasons=flag/
    );
  });

  test('a --specialist run that stopped before routing is named a specialist audit', () => {
    const text = renderComment(
      summary({
        isSpecialistRequested: true,
        reason: 'the brief could not be written',
        route: 'none',
        specialistAuditSignal: undefined,
        verdict: 'parked',
      })
    );

    expect(text).toContain(
      'The brief could not be written. The session that ran the audit offers to run it again.'
    );
    expect(text).toContain('audit=specialist verdict=parked head=');
  });

  test('a quiet offer that did not fire is not mentioned', () => {
    expect(renderComment(summary())).not.toContain('Specialist audit');
  });

  test('a parked audit gives its reason under the verdict', () => {
    const text = renderComment(
      summary({
        reason: 'a confirmed Major was left open: first-review#3',
        verdict: 'parked',
      })
    );

    expect(text).toContain(
      '## 🔴 GAIA Audit: Parked\n\nA confirmed Major was left open: first-review#3. The session that ran the audit'
    );
  });

  test('a reason that ends in a period ends the opening line with one period', () => {
    const text = renderComment(
      summary({reason: 'the retry path is not covered.', verdict: 'parked'})
    );

    expect(text).toContain(
      'The retry path is not covered. The session that ran'
    );
  });

  test.each([
    ['the build broke...', 'The build broke.'],
    ['the build broke…', 'The build broke.'],
    ['the build broke?!', 'The build broke?!'],
    [' the build broke.\n', 'The build broke.'],
    ['...', '...'],
  ])('the opening line ends the reason %j once', (reason, shown) => {
    const text = renderComment(summary({reason, verdict: 'parked'}));

    expect(text).toContain(`\n\n${shown} The session that ran`);
  });

  test('a diverted security finding the run did not fix is counted as not fixed', () => {
    const text = renderComment(
      summary({
        findings: [
          finding({id: 'F1', isSecurity: true}),
          finding({id: 'F2', isSecurity: true, outcome: 'recorded'}),
        ],
      })
    );

    expect(text).toContain(
      'Diverted security findings: 2, 1 not fixed (recorded locally, not shown).'
    );
  });

  test('a refuted security finding is not counted as not fixed', () => {
    const text = renderComment(
      summary({
        findings: [finding({id: 'F1', isSecurity: true, outcome: 'refuted'})],
      })
    );

    expect(text).toContain(
      'Diverted security findings: 1 (recorded locally, not shown).'
    );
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

    expect(text).toContain(
      'Diverted security findings: 1 (recorded locally, not shown).'
    );
    expect(text).not.toContain('token leak detail');
    expect(text).not.toContain('secret-path');
    expect(text).toContain('<!-- gaia-audit-diverted: 1 -->');
  });

  test('tests the evaluator gave no verdict for are reported as not judged', () => {
    const text = renderComment(
      summary({testValue: {checked: 0, recorded: 0, unjudged: 4}})
    );

    expect(text).toContain(
      'Test value check: 4 changed tests not judged, because the evaluator gave no verdict.'
    );
  });

  test('a weak test with no new verdict after its fix is reported', () => {
    const text = renderComment(
      summary({testValue: {checked: 0, notJudgedAgain: 1, recorded: 0}})
    );

    expect(text).toContain(
      'Test value check: 1 weak test that a fix was meant to tighten not judged again, because no new verdict was recorded.'
    );
  });

  test('a clean run whose every finding was diverted shows only their count', () => {
    const text = renderComment(
      summary({
        findings: [finding({isSecurity: true}), finding({isSecurity: true})],
      })
    );

    expect(text).toContain(
      'Diverted security findings: 2 (recorded locally, not shown).'
    );
    expect(text).not.toContain('src/a.ts:4');
  });

  test('a fixed finding is not listed', () => {
    const text = renderComment(summary({findings: [finding()]}));

    expect(text).not.toContain('src/a.ts:4');
    expect(text).not.toContain('pipe');
  });

  test('a path holding a backtick cannot break its row', () => {
    const text = renderComment(
      summary({
        findings: [
          finding({
            file: 'docs/c`d.md',
            outcome: 'recorded',
            severity: 'Minor',
            summary: 'wording',
          }),
        ],
        verdict: 'parked',
      })
    );

    expect(text).toContain('\n  `` docs/c`d.md:4 ``\n');
  });
});

test('a category or path holding a comment delimiter cannot close its finding line', () => {
  const line = renderFindingsBlock(
    summary({
      findings: [
        finding({category: 'x --> <!-- y --!> z', file: 'docs/a-->b--!>c.md'}),
      ],
    })
  )
    .split('\n')
    .find((entry) => entry.startsWith('<!-- gaia-audit-finding:'));

  expect(line?.indexOf('-->')).toBe((line?.length ?? 0) - '-->'.length);
  expect(line?.lastIndexOf('<!--')).toBe(0);
  expect(line).not.toContain('--!>');
});

test.each([
  ['with a line', {file: 'src/a.ts:12'}, 'src/a.ts'],
  ['with a leading ./', {file: './src/a.ts'}, 'src/a.ts'],
  [
    'as its tracked file',
    {file: 'see a.ts', trackedFile: 'src/a.ts'},
    'src/a.ts',
  ],
  [
    'in a top-level b/ folder with no tracked file',
    {file: 'b/src/a.ts'},
    'b/src/a.ts',
  ],
])('a finding line names the file cited %s', (_name, cited, named) => {
  expect(renderFindingsBlock(summary({findings: [finding(cited)]}))).toContain(
    ` path=${named} line=`
  );
});

test('a finding line names a failing CI check by its whole name', () => {
  expect(
    renderFindingsBlock(
      summary({
        findings: [finding({file: 'Vitest (.gaia/cli)', source: 'ci'})],
      })
    )
  ).toContain(' path=Vitest-(.gaia/cli) line=');
});

test('renderFindingsBlock keys the run and each visible finding on one line', () => {
  expect(
    renderFindingsBlock(
      summary({
        findings: [finding({category: 'two words', line: undefined})],
      })
    )
  ).toBe(
    [
      FINDINGS_START,
      `<!-- gaia-audit-run: v1 audit=default verdict=clean head=${'4e7beff99'.padEnd(40, '0')} offered=no reasons=none cost_usd=1.12 wall_seconds=250 calls=3 findings=1 -->`,
      '<!-- gaia-audit-finding: v1 severity=Major outcome=fixed category=two-words source=review path=src/a.ts line=0 -->',
      '<!-- gaia-audit-diverted: 0 -->',
      FINDINGS_END,
    ].join('\n')
  );
});
