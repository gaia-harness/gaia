import {describe, expect, test} from 'vitest';
import {firstSentence, modelDisplayName} from '../comment-format.js';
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
    expect(text).toContain(
      'Judged against the PR description, issue #7, and 29 captured prompts from 2 sessions: 0 requirements.'
    );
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

  test('a quiet offer that did not fire is not mentioned', () => {
    expect(renderComment(summary())).not.toContain('Specialist audit');
  });

  test('oracles that did not finish are reported', () => {
    const note =
      'The oracle script did not finish (exit 124); an oracle it did not reach did not run.';
    const text = renderComment(summary({oracles: note, route: 'specialist'}));

    expect(text).toContain(`### Oracles (advisory)\n\n${note}`);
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

  test('an oracle row the comment has no name for still shows, and no result points at a dropped column', () => {
    const text = renderComment(
      summary({
        oracles: [
          '| Oracle | Status | Result | Output |',
          '|---|---|---|---|',
          '| knip | ran | 2 issues | /out/knip.json |',
          '| advisories | ran (exit 0) | see output | /out/advisories.json |',
          '| semgrep | ran | 3 hits | /out/semgrep.txt |',
        ].join('\n'),
        route: 'specialist',
      })
    );

    expect(text).toContain(
      '| Oracle | Result |\n| --- | --- |\n| knip | 2 issues |\n| dependency advisories | output kept on the auditing machine |\n| semgrep | 3 hits |'
    );
    expect(text).not.toContain('see output');
  });

  test('an oracle result with a scope note keeps the note and still points at no dropped column', () => {
    const text = renderComment(
      summary({
        oracles: [
          '| Oracle | Status | Result | Output |',
          '|---|---|---|---|',
          '| react-doctor | ran | see output (scope unresolved; ran anyway) | /out/rd.json |',
        ].join('\n'),
        route: 'specialist',
      })
    );

    expect(text).toContain(
      '| react-doctor | output kept on the auditing machine (scope unresolved; ran anyway) |'
    );
    expect(text).not.toContain('see output');
  });

  test('a failed oracle shows its status and keeps the scope note from its result', () => {
    const text = renderComment(
      summary({
        oracles: [
          '| Oracle | Status | Result | Output |',
          '|---|---|---|---|',
          '| knip | failed (exit 1) | see output (scope unresolved; ran anyway) | /out/knip.json |',
        ].join('\n'),
        route: 'specialist',
      })
    );

    expect(text).toContain(
      '| knip | failed (exit 1) (scope unresolved; ran anyway) |'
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

  test('a refuted or disputed finding shows its first sentence and who or what refuted it, why', () => {
    const text = renderComment(
      summary({
        findings: [
          finding({
            challenger: 'refuted',
            challengerText: 'REFUTED: guard at src/a.ts:9',
            outcome: 'refuted',
            refutation: {by: 'Challenger', reason: 'guard at src/a.ts:9'},
            summary: 'The guard is missing. It lets a bad path in.',
          }),
          finding({
            challenger: 'stands',
            challengerText: 'STANDS: no guard',
            id: 'F2',
            line: 8,
            outcome: 'refuted',
            refutation: {by: 'Judge', reason: 'the caller checks it first'},
            summary: 'Unchecked input.',
          }),
          finding({
            id: 'F3',
            line: 12,
            outcome: 'disputed',
            refutation: {by: 'Requirements', reason: 'Q3 allows it'},
            summary: 'Retries are unbounded.',
          }),
        ],
      })
    );

    expect(text).toContain(
      [
        '### Refuted',
        '',
        '- **Major** `src/a.ts:4` The guard is missing. Challenger: guard at src/a.ts:9.',
        '  <details><summary>Full finding</summary>',
        '',
        '  The guard is missing. It lets a bad path in.',
        '',
        '  </details>',
        '- **Major** `src/a.ts:8` Unchecked input. Judge: the caller checks it first.',
        '  <details><summary>Full finding</summary>',
        '',
        '  Unchecked input.',
        '',
        '  </details>',
        '- **Major** `src/a.ts:12` Retries are unbounded. Requirements: Q3 allows it.',
        '  <details><summary>Full finding</summary>',
        '',
        '  Retries are unbounded.',
        '',
        '  </details>',
        '',
      ].join('\n')
    );
    expect(text).not.toContain('no guard');
  });

  test('a park lists the unfixed findings it did not stop on, folded, with any question', () => {
    const stopping = finding({id: 'F1', outcome: 'open', summary: 'stops it'});
    const text = renderComment(
      summary({
        findings: [
          stopping,
          finding({
            id: 'F2',
            line: 7,
            outcome: 'recorded',
            question: 'say whether old records must stay readable',
            severity: 'Minor',
            summary: 'Old records fail to parse. Fix: make it optional.',
          }),
          finding({id: 'F3', line: 8, summary: 'already fixed'}),
        ],
        reason: 'a confirmed Major was left open',
        stoppingFindings: [stopping],
        verdict: 'parked',
      }),
      ['park block'],
      [stopping]
    );

    expect(text).toContain(
      [
        '### Unfixed',
        '',
        '- **Minor** `src/a.ts:7` Old records fail to parse. Unsettled: say whether old records must stay readable.',
        '  <details><summary>Full finding</summary>',
        '',
        '  Old records fail to parse. Fix: make it optional.',
        '',
        '  </details>',
        '',
      ].join('\n')
    );
    expect(text).not.toContain('stops it');
    expect(text).not.toContain('already fixed');
  });

  test('a park lists the question a stopping finding raised, the question alone', () => {
    const stopping = finding({
      outcome: 'open',
      question: 'state which approach wins',
      summary: 'conflicting repair',
    });
    const text = renderComment(
      summary({
        findings: [stopping],
        reason: 'it conflicts',
        stoppingFindings: [stopping],
        verdict: 'parked',
      }),
      ['park block'],
      [stopping]
    );

    expect(text).toContain(
      '### Open requirement questions\n\n- `src/a.ts:4`: state which approach wins\n'
    );
    expect(text).not.toContain('conflicting repair');
  });

  test('with no sources read it says so', () => {
    expect(renderComment(summary({sources: undefined}))).toContain(
      'Judged against nothing; the audit stopped before reading its sources.'
    );
  });
});

describe('firstSentence', () => {
  test.each([
    ['One. Two.', 'One.'],
    ['Use `a.B` here. Then more.', 'Use `a.B` here.'],
    ['Say it, e.g. That works. Next.', 'Say it, e.g. That works.'],
    ['Reads (a.ts:3) once. Next', 'Reads (a.ts:3) once.'],
    ['no break at all', 'no break at all'],
    ['Line\nbreak. Next', 'Line break.'],
    ['It is missing. 3 callers pass raw input.', 'It is missing.'],
    ['It is missing. so it leaks.', 'It is missing.'],
    ['It is missing. **Fix** it.', 'It is missing.'],
    ['It is missing. [a](b) shows it.', 'It is missing.'],
    ['Use `x here. Then more.', 'Use `x here.'],
    ['A path (e.g. src) breaks. Next.', 'A path (e.g. src) breaks.'],
  ])('%j leads with %j', (text, lead) => {
    expect(firstSentence(text)).toBe(lead);
  });
});

describe('modelDisplayName', () => {
  test.each([
    ['claude-sonnet-5-5', 'Sonnet 5.5'],
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-haiku-4-5-20251001', 'Haiku 4.5'],
    ['claude-opus-4', 'Opus 4'],
    ['agent:code-audit-shell', 'agent:code-audit-shell'],
    ['default', 'default'],
  ])('%s reads as %s', (id, name) => {
    expect(modelDisplayName(id)).toBe(name);
  });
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
