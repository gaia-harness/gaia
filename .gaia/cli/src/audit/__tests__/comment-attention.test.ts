import {describe, expect, test} from 'vitest';
import {defuseMarkup} from '../comment-format.js';
import {NO_RESIDUALS} from '../comment-opening.js';
import {renderComment} from '../comment.js';
import {SUITE_SOURCE} from '../state.js';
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
    expect(text.match(/Unsettled: which wins\./g)).toHaveLength(1);
    expect(text).not.toContain('unfixed');
  });

  test('says why a disputed one was disputed beside its question', () => {
    const disputed = finding({
      ...conflict,
      outcome: 'disputed',
      refutation: {by: 'Requirements', reason: 'the issue asks for it'},
    });
    const text = renderComment(
      summary({
        findings: [disputed],
        stoppingFindings: [disputed],
        verdict: 'parked',
      })
    );

    expect(text).toContain('### Open requirement questions');
    expect(text).toContain('Requirements: the issue asks for it.');
  });

  test('says no question was stated, naming the finding, when the challenger gave none', () => {
    const text = renderComment(
      summary({
        findings: [
          {...conflict, question: undefined, summary: 'Leaks a token.'},
        ],
        verdict: 'parked',
      })
    );

    expect(text).toContain(
      '### Open requirement questions\n\n- 🔴 **Major** · Leaks a token.<br>Unsettled: the challenger found a requirement conflict and stated no question.\n'
    );
  });
});

test('a park on a failing test suite lists it as blocking the merge, never as out of scope', () => {
  const text = renderComment(
    summary({
      findings: [
        finding({
          file: '',
          line: undefined,
          outcome: 'open',
          source: SUITE_SOURCE,
          summary: 'the full test suite fails',
        }),
      ],
      isAuthored: () => false,
      reason: 'the full test suite still fails after its repair',
      verdict: 'parked',
    })
  );

  expect(text).toMatch(
    /### Blocking the merge\n\n- .*the full test suite fails/
  );
  expect(text).not.toContain('### Also unfixed');
  expect(text).not.toContain('Out of scope');
});

describe('the refuted list', () => {
  test('a clean run lists what it closed as not a defect, and counts none as a residual', () => {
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

    expect(text).toContain('Challenger: guarded upstream.');
    expect(text).toContain('Requirements: no reason recorded.');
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
      'Missing null check on user.<br>Challenger: guarded upstream.'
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

    expect(text).toMatch(
      /`src\/a\.ts:4`\n\n {2}<\/details>\n+Test notes:\n\n- The security test for X was not written: no report\n/
    );
    expect(text.indexOf('### Refuted')).toBeLessThan(
      text.indexOf('Test notes:')
    );
  });
});

describe('a failed distillation', () => {
  test('gives its reason, not that the sources went unread', () => {
    const text = renderComment(
      summary({
        reason: 'the distiller returned no requirement list twice',
        requirements: [],
        sources: undefined,
        verdict: 'parked',
      })
    );

    expect(text).toContain(
      'The distiller returned no requirement list twice. The session that ran the audit'
    );
    expect(text).not.toContain('stopped before reading its sources');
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

// One of each kind of row a park can stop on.
const numberedPark = (isUnattended: boolean) => {
  const stoppingFindings = [
    finding({id: 'F1', outcome: 'open', summary: 'Stops it.'}),
    finding({
      id: 'F2',
      outcome: 'open',
      question: 'which wins',
      summary: 'Conflicting repair.',
    }),
    finding({
      file: 'src/secret.ts',
      id: 'F3',
      isSecurity: true,
      outcome: 'open',
      severity: 'Critical',
      summary: 'Leaks a token.',
    }),
  ];

  return summary({
    findings: stoppingFindings,
    isUnattended,
    reason: 'a confirmed Major was left open',
    stoppingFindings,
    verdict: 'parked',
  });
};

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
        '- 🔴 **Major** · The guard is missing.<br>Challenger: guard at src/a.ts:9.',
        '  <details><summary>Impact and suggested fix</summary>',
        '',
        '  **Impact:** It lets a bad path in.',
        '',
        '  **Suggested fix:** not given by the review',
        '',
        '  `src/a.ts:4`',
        '',
        '  </details>',
        '- 🔴 **Major** · Unchecked input.<br>Judge: the caller checks it first.',
        '  <details><summary>Impact and suggested fix</summary>',
        '',
        '  **Impact:** not given by the review',
        '',
        '  **Suggested fix:** not given by the review',
        '',
        '  `src/a.ts:8`',
        '',
        '  </details>',
        '- 🔴 **Major** · Retries are unbounded.<br>Requirements: Q3 allows it.',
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
      ['park block']
    );

    expect(text).toContain(
      [
        '### Also unfixed',
        '',
        '- 🔵 **Minor** · Old records fail to parse.<br>Would need another audit run · Unsettled: say whether old records must stay readable.',
        '  <details><summary>Impact and suggested fix</summary>',
        '',
        '  **Impact:** not given by the review',
        '',
        '  **Suggested fix:** make it optional.',
        '',
        '  `src/a.ts:7`',
        '',
        '  </details>',
        '',
      ].join('\n')
    );
    expect(text).toContain('### Blocking the merge');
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
      ['park block']
    );

    expect(text).toContain('· The flag is dropped.<br>');
    expect(text).toContain('**Impact:** "strict" no longer applies.');
  });

  test('a park lists the question a stopping finding raised, beside what the finding is', () => {
    const stopping = finding({
      failureScenario: 'One repair undoes the other.',
      outcome: 'open',
      question: 'state which approach wins',
      summary: 'Conflicting repair.',
    });
    const text = renderComment(
      summary({
        findings: [stopping],
        reason: 'it conflicts',
        stoppingFindings: [stopping],
        verdict: 'parked',
      }),
      ['park block']
    );

    expect(text).toContain(
      [
        '### Open requirement questions',
        '',
        '- 🔴 **Major** · Conflicting repair.<br>Unsettled: state which approach wins.',
        '  <details><summary>Impact and suggested fix</summary>',
        '',
        '  **Impact:** One repair undoes the other.',
      ].join('\n')
    );
    expect(text).not.toContain('unfixed');
    expect(text).not.toContain('Blocking the merge');
  });

  test('an unattended park that shows the steps numbers every finding an accept line names', () => {
    const text = renderComment(numberedPark(true), ['steps']);

    expect(text).toContain('Stops it.<br>Finding 2');
    expect(text).toContain(
      'Conflicting repair.<br>Finding 3 · Unsettled: which wins.'
    );
    expect(text).toContain(
      '- 🚨 **Critical** · A security finding (details kept on your machine)<br>Finding 1\n'
    );
    expect(text).not.toContain('Leaks a token');
    expect(text).not.toContain('src/secret.ts');
  });

  test('a security finding gets no row when the steps are elsewhere or the session asks', () => {
    for (const text of [
      renderComment(numberedPark(true)),
      renderComment(numberedPark(false)),
    ]) {
      expect(text).not.toContain('Finding 1');
      expect(text).not.toContain('details kept');
    }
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
      'Wording differs.<br>Would need another audit run · Unsettled: the challenger found a requirement conflict and stated no question.'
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

    expect(text).toContain('- 🔴 **Major** · <br>Challenger: guarded.');
  });
});
