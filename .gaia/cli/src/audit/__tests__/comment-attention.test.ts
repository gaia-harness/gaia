import {describe, expect, test} from 'vitest';
import {verdictDetail} from '../challenge-verdict.js';
import {defuseMarkup} from '../comment-format.js';
import {renderComment} from '../comment.js';
import {acceptedLines} from '../park-comment.js';
import {finding, summary} from './comment-fixtures.js';

const conflict = finding({
  challenger: 'requirement-conflict',
  id: 'F3',
  line: 4,
  outcome: 'open',
  question: 'which wins',
});

describe('a park that stopped on a requirement conflict', () => {
  test('lists the conflicting finding once, as a question, when the park block quotes it', () => {
    const text = renderComment(
      summary({findings: [conflict], verdict: 'parked'}),
      ['park block'],
      [conflict]
    );

    expect(text).toContain('### Open requirement questions');
    expect(text).not.toContain('### Unfixed');
    expect(text).not.toContain('Unsettled:');
  });

  test('shows an unquoted conflicting finding under Unfixed and its question alone', () => {
    const text = renderComment(
      summary({
        findings: [{...conflict, summary: 'Retry loop never terminates.'}],
        verdict: 'parked',
      })
    );

    expect(text).toContain(
      '### Open requirement questions\n\n- `src/a.ts:4`: which wins\n'
    );
    expect(text).toContain('### Unfixed');
    expect(text).toContain('Retry loop never terminates.');
  });

  test('says no question was stated when the challenger gave none', () => {
    const text = renderComment(
      summary({
        findings: [{...conflict, question: undefined}],
        verdict: 'parked',
      })
    );

    expect(text).toContain('- `src/a.ts:4`: no question stated');
  });

  test('puts the specialist fold after the unfixed list', () => {
    const text = renderComment(
      summary({
        findings: [finding({id: 'F9', outcome: 'recorded', severity: 'Minor'})],
        oracles:
          '| Oracle | Status | Result | Output |\n| knip | ran | ok | x |',
        route: 'specialist',
        rulings: ['a ruling'],
        verdict: 'parked',
      }),
      ['park block']
    );

    expect(text.indexOf('### Unfixed')).toBeLessThan(
      text.indexOf('Challenger rulings and oracles')
    );
  });
});

describe('the refuted list', () => {
  test('a disputed finding with no refutation record reads as the requirements', () => {
    const text = renderComment(
      summary({findings: [finding({outcome: 'disputed'})]})
    );

    expect(text).toContain('Requirements: no reason recorded.');
  });

  test('a summary with no sentence end gets one before the reason', () => {
    const text = renderComment(
      summary({
        findings: [
          finding({
            outcome: 'refuted',
            refutation: {by: 'Challenger', reason: 'guarded upstream'},
            summary: 'Missing null check on user',
          }),
        ],
      })
    );

    expect(text).toContain(
      'Missing null check on user. Challenger: guarded upstream.'
    );
  });
});

describe('test notes', () => {
  test('follow a lead line, not the refuted list', () => {
    const text = renderComment(
      summary({
        findings: [
          finding({
            outcome: 'refuted',
            refutation: {by: 'Challenger', reason: 'guarded'},
          }),
        ],
        tests: ['The security test for X was not written: no report'],
      })
    );

    expect(text).toContain(
      'Challenger: guarded.\n\nTest notes:\n\n- The security test for X was not written: no report\n'
    );
  });
});

describe('judged against', () => {
  test('a failed distillation shows a warning, not that the sources went unread', () => {
    const text = renderComment(
      summary({
        isDistillationFailed: true,
        reason: 'the distiller returned no requirement list twice',
        requirements: [],
        sources: undefined,
        verdict: 'parked',
      })
    );

    expect(text).toContain(
      'No requirements: distillation failed; the audit stopped before judging anything.'
    );
    expect(text).not.toContain('stopped before reading its sources');
  });

  test('a failed distillation published after the head moved still shows the warning', () => {
    const text = renderComment(
      summary({
        isDistillationFailed: true,
        reason: 'the PR head abc1234 is not the audited head',
        requirements: [],
        sources: undefined,
        verdict: 'parked',
      })
    );

    expect(text).toContain(
      'No requirements: distillation failed; the audit stopped before judging anything.'
    );
  });
});

describe('verdictDetail', () => {
  test.each([
    ['REFUTED', 'REFUTED: guard at src/a.ts:9', 'guard at src/a.ts:9'],
    ['REFUTED', 'REFUTED — `src/a.ts:42` guards it', '`src/a.ts:42` guards it'],
    [
      'REFUTED',
      'REFUTED (guard at src/a.ts:42) already handles null',
      '(guard at src/a.ts:42) already handles null',
    ],
    ['REFUTED', 'REFUTED**: guarded', 'guarded'],
    ['REFUTED', 'REFUTED `src/a.ts:42` guards it', '`src/a.ts:42` guards it'],
    ['REFUTED', 'REFUTED`: guarded', 'guarded'],
    ['REFUTED', 'REFUTED', ''],
  ])('%s line %j reads %j', (keyword, line, detail) => {
    expect(verdictDetail(keyword, line)).toBe(detail);
  });
});

describe('model-written summaries in the park block', () => {
  test('an accepted finding cannot open an HTML comment', () => {
    const [line = ''] = acceptedLines([
      {
        finding: finding({summary: 'see <!-- note'}),
        reason: 'by design',
      } as never,
    ]);

    expect(line).toContain(defuseMarkup('see <!-- note'));
    expect(line).not.toContain('<!--');
  });
});
