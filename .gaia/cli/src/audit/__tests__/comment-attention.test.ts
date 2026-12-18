import {describe, expect, test} from 'vitest';
import {findVerdict, verdictDetail} from '../challenge-verdict.js';
import {defuseMarkup} from '../comment-format.js';
import {NO_RESIDUALS} from '../comment-left.js';
import {renderComment} from '../comment.js';
import {finding, summary} from './comment-fixtures.js';

const conflict = finding({
  challenger: 'requirement-conflict',
  id: 'F3',
  line: 4,
  outcome: 'open',
  question: 'which wins',
});

describe('a park that stopped on a requirement conflict', () => {
  test('lists the conflicting finding once, as a question', () => {
    const text = renderComment(
      summary({findings: [conflict], verdict: 'parked'})
    );

    expect(text).toContain('### Open requirement questions');
    expect(text).not.toContain('### Unfixed');
    expect(text).not.toContain('Unsettled:');
  });

  test('says no question was stated, naming the finding, when the challenger gave none', () => {
    const text = renderComment(
      summary({
        findings: [
          {...conflict, question: undefined, summary: 'Leaks a token. More.'},
        ],
        verdict: 'parked',
      })
    );

    expect(text).toContain(
      '- `src/a.ts:4`: no question stated (Leaks a token.)\n'
    );
    expect(text).not.toContain('More.');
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
  test('a clean run lists no finding closed as not a defect', () => {
    const text = renderComment(
      summary({
        findings: [
          finding({
            outcome: 'refuted',
            refutation: {by: 'Challenger', reason: 'guarded upstream'},
          }),
          finding({id: 'F2', outcome: 'disputed'}),
        ],
      })
    );

    expect(text).not.toContain('### Refuted');
    expect(text).toContain(NO_RESIDUALS);
  });

  test('a disputed finding with no refutation record reads as the requirements', () => {
    const text = renderComment(
      summary({
        findings: [finding({outcome: 'disputed'})],
        verdict: 'parked',
      })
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
        verdict: 'parked',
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
        verdict: 'parked',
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
    const text = renderComment(
      summary({
        accepted: [
          {
            finding: finding({summary: 'see <!-- note'}),
            reason: 'by design',
          } as never,
        ],
      })
    );
    const row =
      text.split('\n').find((line) => line.endsWith('Kept by decision')) ?? '';

    expect(row).toContain(defuseMarkup('see <!-- note'));
    expect(row).not.toContain('<!--');
  });
});

describe('the refuted and unfixed lists', () => {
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
        verdict: 'parked',
      })
    );

    expect(text).toContain(
      [
        '### Refuted',
        '',
        '- **Major** `src/a.ts:4` The guard is missing. Challenger: guard at src/a.ts:9.',
        '- **Major** `src/a.ts:8` Unchecked input. Judge: the caller checks it first.',
        '- **Major** `src/a.ts:12` Retries are unbounded. Requirements: Q3 allows it.',
        '',
      ].join('\n')
    );
    expect(text).not.toContain('bad path');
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
        '- `src/a.ts:7` Old records fail to parse. Unsettled: say whether old records must stay readable.',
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

  test('an unfixed row ends at its first sentence when the next one opens with a quote', () => {
    const stopping = finding({id: 'F1', outcome: 'open', summary: 'stops it'});
    const text = renderComment(
      summary({
        findings: [
          stopping,
          finding({
            id: 'F2',
            line: 7,
            outcome: 'recorded',
            summary: 'The flag is dropped. "strict" no longer applies.',
          }),
        ],
        reason: 'a confirmed Major was left open',
        stoppingFindings: [stopping],
        verdict: 'parked',
      }),
      ['park block'],
      [stopping]
    );

    expect(text).toMatch(/`src\/a\.ts:7` The flag is dropped\.\n/);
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
      []
    );

    expect(text).toContain(
      '### Open requirement questions\n\n- `src/a.ts:4`: state which approach wins\n'
    );
    expect(text).not.toContain('conflicting repair');
    expect(text).not.toContain('### Unfixed');
  });

  test('an unfixed row with no stated question takes the same unsettled tail as its residual row', () => {
    const text = renderComment(
      summary({
        findings: [
          finding({
            challenger: 'requirement-conflict',
            id: 'F5',
            outcome: 'recorded',
            severity: 'Minor',
            summary: 'Wording differs.',
          }),
        ],
        verdict: 'parked',
      })
    );

    expect(text).toContain(
      'Wording differs. Unsettled: the challenger found a requirement conflict and stated no question.'
    );
  });

  test('a multi-sentence question shows whole on the row', () => {
    const text = renderComment(
      summary({
        findings: [
          finding({
            outcome: 'recorded',
            question: 'Should it be per-user? The brief says shared.',
            severity: 'Minor',
          }),
        ],
        verdict: 'parked',
      })
    );

    expect(text).toContain(
      'Unsettled: Should it be per-user? The brief says shared.'
    );
  });

  test('a blocking conflict with no question shows no finding text', () => {
    const stopping = finding({
      challenger: 'requirement-conflict',
      outcome: 'open',
      summary: 'Leaks a token.',
    });
    const text = renderComment(
      summary({
        findings: [stopping],
        reason: 'conflict',
        stoppingFindings: [stopping],
        verdict: 'parked',
      }),
      ['park block'],
      []
    );

    expect(text).toContain('- `src/a.ts:4`: no question stated\n');
    expect(text).not.toContain('Leaks a token.');
  });

  test('a security finding with a question is noted on a clean run', () => {
    const text = renderComment(
      summary({
        findings: [
          finding({isSecurity: true, outcome: 'recorded', question: 'which?'}),
        ],
      })
    );

    expect(text).toContain(
      'A security finding raised a requirement question (recorded locally).'
    );
    expect(text).not.toContain('### Open requirement questions');
  });

  test('a finding with an empty summary leaves no double space', () => {
    const text = renderComment(
      summary({
        findings: [
          finding({
            outcome: 'refuted',
            refutation: {by: 'Challenger', reason: 'guarded'},
            summary: '',
          }),
        ],
        verdict: 'parked',
      })
    );

    expect(text).toContain('- **Major** `src/a.ts:4` Challenger: guarded.');
  });
});

describe('a verdict line with punctuation after its keyword', () => {
  test.each([
    [
      'REFUTED. The guard at a.ts:9 handles it',
      'The guard at a.ts:9 handles it',
    ],
    ['REFUTED, see a.ts', 'see a.ts'],
  ])('%j reads %j', (line, detail) => {
    expect(verdictDetail('REFUTED', line)).toBe(detail);
  });

  test('a keyword written as code keeps the closing backtick of a trailing span', () => {
    const found = findVerdict('`REFUTED`: see `src/a.ts`', ['REFUTED']);

    expect(found?.line).toBe('REFUTED`: see `src/a.ts`');
    expect(verdictDetail('REFUTED', found?.line ?? '')).toBe('see `src/a.ts`');
  });
});
