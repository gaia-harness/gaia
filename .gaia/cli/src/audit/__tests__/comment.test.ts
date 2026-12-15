import {describe, expect, test} from 'vitest';
import {costSection} from '../comment-tables.js';
import {
  FINDINGS_END,
  FINDINGS_START,
  renderComment,
  renderFindingsBlock,
  SUMMARY_MARKER,
} from '../comment.js';
import {call, finding, summary} from './comment-fixtures.js';

describe('renderComment', () => {
  test('a clean audit with no findings renders as the approved mockup', () => {
    expect(renderComment(summary())).toBe(
      [
        SUMMARY_MARKER,
        '## GAIA audit: clean',
        '',
        'No findings. $1.12, 4m10s.',
        '',
        '<details><summary>Cost and time</summary>',
        '',
        '| Step | Model | Cost | Time |',
        '| --- | --- | --- | --- |',
        '| Brief | Sonnet 5.5 | $0.21 | 0m12s |',
        '| Review | Opus 5.5 | $0.84 | 3m31s |',
        '| Test value check | Sonnet 5.5 | $0.07 | 0m27s |',
        '',
        '</details>',
        '',
        'Judged against the PR description and 12 captured prompts from 2 sessions: 3 requirements.',
        '',
        '<!-- gaia-audit-leftovers:start -->',
        '<!-- gaia-audit-leftovers:end -->',
        '',
        FINDINGS_START,
        `<!-- gaia-audit-run: v1 audit=default verdict=clean head=${'4e7beff99'.padEnd(40, '0')} offered=no reasons=none cost_usd=1.12 wall_seconds=250 calls=3 findings=0 -->`,
        '<!-- gaia-audit-diverted: 0 -->',
        FINDINGS_END,
        '',
      ].join('\n')
    );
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

  test('closing issues read as context only are named after the sources', () => {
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
      `Issues #8 and #9 were treated as context only: an issue whose author cannot write to the repository, or whose author's permission could not be read, sets no requirement.`
    );
  });

  test('closing references left unread are named after the sources', () => {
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
      'Closing references elsewhere/repo#50 and #8 were left out: one outside this repository, or one the audit could not read, sets no requirement and gives no context.'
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
      `Issue #8 was treated as context only: an issue whose author cannot write to the repository, or whose author's permission could not be read, sets no requirement. 2 requirements with a source or text the audit cannot trust were dropped.`
    );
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
        requirements: [{id: 'Q1', source: 'prompt', text: 'x'}],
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

  test('unfixed and security findings share one subject in the offer clause', () => {
    const text = renderComment(
      summary({
        specialistAuditSignal: {
          findingCounts: {critical: 1, major: 0, security: 2},
          firedPaths: [],
          isFired: true,
          reasons: [],
        },
      })
    );

    expect(text).toContain(
      'the review left 1 Critical finding unfixed and raised 2 security findings.'
    );
  });

  test('fixed findings with a fired signal name the offer as counts and kinds of reason', () => {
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

    expect(text).toContain(
      '## GAIA audit: clean\n\n2 Major findings, all fixed. $1.12, 4m10s.\n'
    );
    expect(text).toContain(
      '**Specialist audit offered** for 2 kinds of reason: 3 changed paths are audit machinery or in the signal file (`a.sh`, `b.ts`, 1 more), and the review left 2 Major findings unfixed.'
    );
    expect(text).not.toContain('t/a.bats');
    expect(text).not.toContain('denies a');
    expect(text).not.toContain('the other fix');
    expect(text).toContain('offered=yes reasons=paths:3,major:2');
    expect(text).toContain(
      '<!-- gaia-audit-finding: v1 severity=Major outcome=fixed category=correctness source=review path=src/a.ts line=4 -->'
    );
  });

  test('a specialist audit shows its own sections and names the flag', () => {
    const text = renderComment(
      summary({
        findings: [
          finding({challenger: 'stands'}),
          finding({id: 'F2', outcome: 'polish', severity: 'Minor'}),
        ],
        oracles: [
          '| Oracle | Status | Result | Output |',
          '| --- | --- | --- | --- |',
          '| react-doctor | skipped: no .ts or .tsx change | - | - |',
          '| knip | ran | 2 issues | knip-output.txt |',
        ].join('\n'),
        route: 'specialist',
        rulings: ['Second look on F1: stands.'],
        securityTests: [
          {file: 't/a.bats', status: 'held-out', title: 'refuses a quote'},
        ],
        specialistAuditSignal: undefined,
        testValue: {checked: 4, recorded: 1},
      })
    );

    expect(text).toContain('2 findings; 1 fixed, 1 polish.');
    expect(text).toContain('Asked for with `--specialist`.');
    expect(text).toContain(
      '<details><summary>Challenger rulings and oracles</summary>\n\n### Challenger and judge rulings\n\n- Second look on F1: stands.'
    );
    expect(text).not.toContain('Polish recorded');
    expect(text).toContain(
      'Tests: 1 security test fails after one code fix and was held out of the commit.'
    );
    expect(text).not.toContain('t/a.bats');
    expect(text).not.toContain('refuses a quote');
    expect(text).not.toContain('Test value check:');
    expect(text).toContain(
      '| Oracle | Result |\n| --- | --- |\n| react-doctor | skipped: no .ts or .tsx change |\n| knip | 2 issues |\n\n</details>'
    );
    expect(text).not.toContain('knip-output.txt');
    expect(text).toMatch(
      /audit=specialist verdict=clean head=\w+ offered=asked reasons=flag/
    );
  });

  test('an unattended escalation says why it ran without an offer', () => {
    const text = renderComment(
      summary({
        route: 'specialist',
        specialistAuditSignal: {
          findingCounts: {critical: 0, major: 7, security: 0},
          firedPaths: ['a', 'b', 'c', 'd', 'e'],
          isFired: true,
          reasons: [],
        },
      })
    );

    expect(text).toContain(
      'Run after the audit, because no one was there to offer it to: 5 signal paths changed and the review left 7 Major findings unfixed.'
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

    expect(text).toContain('Parked because the brief could not be written.');
    expect(text).toContain('Asked for with `--specialist`.');
    expect(text).toContain('audit=specialist verdict=parked head=');
  });

  test('a specialist run with no rulings and no oracles folds nothing', () => {
    expect(
      renderComment(summary({oracles: '', route: 'specialist', rulings: []}))
    ).not.toContain('Challenger rulings and oracles');
  });

  test('a light route names its reason, with markup defused, and what it skipped', () => {
    const text = renderComment(
      summary({route: 'light', routeReason: 'docs only <!-- x -->'})
    );

    expect(text).toContain(
      'Light route: docs only <!- - x - ->; challengers, fix reviews and the PR review were skipped.'
    );
  });

  test('a quiet offer that did not fire is not mentioned', () => {
    expect(renderComment(summary())).not.toContain('Specialist audit');
  });

  test('a parked audit opens with its reason instead of figures', () => {
    const text = renderComment(
      summary({
        reason: 'a confirmed Major was left open: first-review#3',
        verdict: 'parked',
      })
    );

    expect(text).toContain(
      '## GAIA audit: parked\n\nParked because a confirmed Major was left open: first-review#3.\n\n<details><summary>Cost and time</summary>'
    );
  });

  test('a reason that ends in a period ends the opening line with one period', () => {
    const text = renderComment(
      summary({reason: 'the retry path is not covered.', verdict: 'parked'})
    );

    expect(text).toContain('Parked because the retry path is not covered.\n');
  });

  test.each([
    ['the build broke...', 'the build broke.'],
    ['the build broke…', 'the build broke.'],
    ['the build broke?!', 'the build broke?!'],
    [' the build broke.\n', 'the build broke.'],
    ['...', '...'],
  ])('the opening line ends the reason %j once', (reason, shown) => {
    const text = renderComment(summary({reason, verdict: 'parked'}));

    expect(text).toContain(`Parked because ${shown}\n`);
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

  test('the opening line counts only the visible findings', () => {
    const text = renderComment(
      summary({
        findings: [
          finding(),
          finding({id: 'F2', isSecurity: true, outcome: 'refuted'}),
        ],
      })
    );

    expect(text).toContain('1 Major finding, fixed. $1.12, 4m10s.');
    expect(text).not.toContain('refuted');
  });

  test('tests the evaluator gave no verdict for are reported as not judged', () => {
    const text = renderComment(
      summary({testValue: {checked: 0, recorded: 0, unjudged: 4}})
    );

    expect(text).toContain(
      'Test value check: 4 changed tests not judged, because the evaluator gave no verdict.'
    );
  });

  test('a clean run whose every finding was diverted never opens with no findings', () => {
    const text = renderComment(
      summary({
        findings: [finding({isSecurity: true}), finding({isSecurity: true})],
      })
    );

    expect(text).toContain('No findings shown; 2 security findings diverted.');
  });

  test('a fixed finding is not listed, only counted', () => {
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

    expect(text).toContain('- **Minor** `` docs/c`d.md:4 `` wording.\n');
  });

  test('with no sources read it says so', () => {
    expect(renderComment(summary({sources: undefined}))).toContain(
      'Judged against nothing; the audit stopped before reading its sources.'
    );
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

// `0m00s` or `-0m20s` to seconds.
const seconds = (time: string): number => {
  const match = /^(-?)(\d+)m(\d+)s$/.exec(time);

  if (match === null) throw new Error(`unreadable time ${time}`);

  const sign = match[1] === '-' ? -1 : 1;

  return sign * (Number(match[2]) * 60 + Number(match[3]));
};

describe('costSection', () => {
  test('the Time column sums to the headline when gates, security tests, CI waits and parallel calls fill the run', () => {
    const lines = costSection(
      summary({
        calls: [
          call('Review', 60, {startedAtMs: 0}),
          call('Second look', 30, {startedAtMs: 100_000}),
          call('Second look', 30, {startedAtMs: 110_000}),
        ],
        pricedCalls: [
          {costUsd: 1, model: 'claude-opus-5-5'},
          {costUsd: 0.5, model: 'claude-opus-5-5'},
          {costUsd: 0.5, model: 'claude-opus-5-5'},
        ],
        stageTimings: [
          {endMs: 260_000, name: 'Checks', startMs: 200_000},
          {endMs: 290_000, name: 'Security tests', startMs: 260_000},
          {endMs: 420_000, name: 'Waiting for CI', startMs: 300_000},
          {endMs: 440_000, name: 'Checks', startMs: 430_000},
        ],
        wallSeconds: 500,
      })
    );
    const rows = lines.filter(
      (line) =>
        line.startsWith('| ') &&
        !line.startsWith('| Step') &&
        !line.startsWith('| ---')
    );

    expect(rows.slice(3)).toEqual([
      '| Checks (2 runs) | - | $0.00 | 1m10s |',
      '| Security tests | - | $0.00 | 0m30s |',
      '| Waiting for CI | - | $0.00 | 2m00s |',
      '| Parallel overlap | - | $0.00 | -0m20s |',
      '| Other | - | $0.00 | 3m00s |',
    ]);
    expect(
      rows
        .map((row) => seconds(row.split('|', 5)[4]?.trim() ?? ''))
        .reduce((sum, value) => sum + value, 0)
    ).toBe(500);
  });

  test('rounding each row alone adds no overlap between stages that ran apart', () => {
    const lines = costSection(
      summary({
        calls: [],
        pricedCalls: [],
        stageTimings: [
          {endMs: 600, name: 'Checks', startMs: 0},
          {endMs: 1600, name: 'Oracles', startMs: 1000},
        ],
        wallSeconds: 2,
      })
    );

    expect(lines.join('\n')).not.toContain('Parallel overlap');
  });

  test('stage rows that each round up still sum to the headline', () => {
    const lines = costSection(
      summary({
        calls: [],
        pricedCalls: [],
        stageTimings: [
          {endMs: 500, name: 'Checks', startMs: 0},
          {endMs: 1000, name: 'Security tests', startMs: 500},
          {endMs: 1500, name: 'Waiting for CI', startMs: 1000},
        ],
        wallSeconds: 2,
      })
    );
    const times = lines
      .filter((line) => line.includes('$0.00'))
      .map((row) => seconds(row.split('|', 5)[4]?.trim() ?? ''));

    expect(times.reduce((sum, value) => sum + value, 0)).toBe(2);
    expect(times.filter((value) => value < 0)).toEqual([]);
  });

  test('a stage that rounds to zero seconds keeps its row', () => {
    expect(
      costSection(
        summary({
          stageTimings: [{endMs: 400, name: 'Security tests', startMs: 0}],
        })
      )
    ).toContain('| Security tests | - | $0.00 | 0m00s |');
  });

  test('a run its calls account for wholly shows no Other or overlap row', () => {
    expect(costSection(summary()).join('\n')).not.toMatch(
      /Other|Parallel overlap/
    );
  });
});
