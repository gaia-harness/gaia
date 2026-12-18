import {describe, expect, test} from 'vitest';
import {acceptKey} from '../accept.js';
import type {Acceptance} from '../accept.js';
import {renderComment} from '../comment.js';
import {clean, MAJOR, raised} from './accept-heads-world.js';
import {finding, summary} from './comment-fixtures.js';

describe('an accepted defect this run fixed', () => {
  test('a security accept is no longer counted as kept', () => {
    const security = {
      ...MAJOR,
      finding: {...MAJOR.finding, isSecurity: true},
    };

    expect(
      clean([security], [raised({isSecurity: true, outcome: 'fixed'})])
    ).not.toContain('Kept by decision: a security finding');
  });

  test('raised past its accepted severity and fixed, it gets no kept row', () => {
    expect(
      clean([MAJOR], [raised({outcome: 'fixed', severity: 'Critical'})])
    ).not.toContain('Kept by decision');
  });
});

describe('a defect accepted on two heads', () => {
  test('gets one kept row, at its most severe accept', () => {
    const comment = clean([
      MAJOR,
      {...MAJOR, finding: {...MAJOR.finding, severity: 'Critical'}},
    ]);

    expect(comment.split('X races Y.<br>Kept by decision')).toHaveLength(2);
    expect(comment).toContain('**Critical**');
  });
});

describe('a clean run’s finding on the pull request description', () => {
  test('is shown, though it is not left in the code', () => {
    const comment = renderComment(
      summary({
        findings: [
          finding({
            file: 'PR body',
            outcome: 'recorded',
            severity: 'Major',
            summary: 'The body claims a compatible migration.',
          }),
        ],
        verdict: 'clean',
      })
    );

    expect(comment).toContain('### In the pull request description');
    expect(comment).toContain('The body claims a compatible migration.');
  });

  test('a Minor folds its impact and suggested fix', () => {
    const comment = renderComment(
      summary({
        findings: [
          finding({
            file: 'PR body',
            outcome: 'recorded',
            severity: 'Minor',
            summary: 'The body names the old flag. Fix: name the new one.',
          }),
        ],
        verdict: 'clean',
      })
    );

    expect(comment).toContain(
      '- 🔵 **Minor** · The body names the old flag.\n' +
        '  <details><summary>Impact and suggested fix</summary>'
    );
    expect(comment).toContain('**Suggested fix:** name the new one.');
    expect(comment).toMatch(/^ {2}`PR body:\d+`$/m);
  });

  test('one a person accepted is listed once, not as left in the code', () => {
    const accepted: Acceptance = {
      finding: {
        file: 'PR body',
        id: 'pr-review#2',
        isSecurity: false,
        number: 1,
        severity: 'Major',
        summary: 'The body claims a compatible migration.',
      },
      reason: 'by design',
    };
    const comment = clean(
      [accepted],
      [
        finding({
          file: 'PR body',
          id: 'pr-review#2',
          outcome: 'recorded',
          severity: 'Major',
          summary: 'The body claims a compatible migration.',
        }),
      ]
    );

    expect(
      comment.split('The body claims a compatible migration.')
    ).toHaveLength(2);
    expect(comment).not.toContain('Kept by decision');
  });

  test('one this run settled under the accept’s echoed key is listed once', () => {
    const accepted: Acceptance = {
      finding: {
        file: 'PR body',
        id: 'pr-review#2',
        isScopeExceeded: true,
        isSecurity: false,
        number: 1,
        severity: 'Major',
        summary: 'The body claims X.',
      },
      reason: 'by design',
    };
    const comment = clean(
      [accepted],
      [
        finding({
          echoedAccept: 'The body claims X.',
          file: 'PR body',
          id: acceptKey(accepted) ?? '',
          outcome: 'scope-exceeded',
          severity: 'Major',
          summary: 'The body still claims X.',
        }),
      ]
    );

    expect(comment).toContain('The body still claims X.');
    expect(comment).not.toContain('Kept by decision');
  });

  test('one this run raised above the accepted severity is listed once', () => {
    const comment = clean(
      [
        {
          finding: {
            file: 'PR body',
            id: 'pr-review#2',
            isSecurity: false,
            number: 1,
            severity: 'Major',
            summary: 'The body claims X.',
          },
          reason: 'by design',
        },
      ],
      [
        finding({
          file: 'PR body',
          id: 'pr-review#7',
          outcome: 'recorded',
          severity: 'Critical',
          summary: 'The body claims X.',
        }),
      ]
    );

    expect(comment).not.toContain('Kept by decision');
  });

  test('one a narrow run carried under the accept’s echoed key keeps the kept row', () => {
    const accepted: Acceptance = {
      finding: {
        file: 'PR body',
        id: 'pr-review#2',
        isScopeExceeded: true,
        isSecurity: false,
        number: 1,
        severity: 'Major',
        summary: 'The body claims X.',
      },
      reason: 'by design',
    };
    const comment = renderComment(
      summary({
        everyAccept: [accepted],
        findings: [],
        headAccepts: [],
        tier: {
          ancestor: 'c'.repeat(40),
          isSpecialistSeed: false,
          paths: ['wiki/A.md'],
          priorFindings: [
            {
              file: 'PR body',
              id: acceptKey(accepted) ?? '',
              outcome: 'scope-exceeded',
              severity: 'Major',
              summary: 'The body still claims X.',
            },
          ],
          reason: 'prose only',
          tier: 'prose',
        },
        verdict: 'clean',
      })
    );

    expect(comment).toContain('The body still claims X.');
    expect(comment).toContain('The body claims X.<br>Kept by decision');
  });

  test('one a person accepted that this run did not raise keeps its kept row', () => {
    expect(
      clean([
        {
          finding: {
            file: 'PR body',
            id: 'pr-review#2',
            isSecurity: false,
            number: 1,
            severity: 'Major',
            summary: 'The body claims a compatible migration.',
          },
          reason: 'by design',
        },
      ])
    ).toContain('The body claims a compatible migration.<br>Kept by decision');
  });
});

describe('an accepted defect this run raised as security', () => {
  test.each([
    ['under new words on the same file', {summary: 'Y forges a token.'}],
    ['above its accepted severity', {severity: 'Critical'}],
    ['in another file, under the same words', {file: 'src/b.ts'}],
  ] as const)('%s stays out of the comment', (_name, overrides) => {
    const comment = clean(
      [MAJOR],
      [raised({isSecurity: true, outcome: 'recorded', ...overrides})]
    );

    expect(comment).not.toContain(MAJOR.finding.summary);
    expect(comment).not.toContain(MAJOR.impact);
  });
});

describe('an accepted defect raised above its accepted severity', () => {
  test('is not also listed as kept on the run it parks', () => {
    const comment = renderComment(
      summary({
        everyAccept: [MAJOR],
        findings: [raised({outcome: 'open', severity: 'Critical'})],
        headAccepts: [],
        verdict: 'parked',
      })
    );

    expect(comment).not.toContain('Kept by decision');
  });
});
