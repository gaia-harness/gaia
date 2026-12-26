import {describe, expect, test} from 'vitest';
import {attributeBody} from '../../residue/attribution.js';
import {computeCandidates} from '../../residue/compute-candidates.js';
import {renderLeftovers, residueText} from '../../residue/leftovers.js';
import {acceptKey} from '../accept.js';
import type {Acceptance} from '../accept.js';
import {RESIDUE_NEXT_STEP, UNOFFERED_NEXT_STEP} from '../comment-left.js';
import {renderComment, SUMMARY_MARKER} from '../comment.js';
import {settleLeftovers} from '../leftover-settle.js';
import {REASON_TAGS} from '../reason-tags.js';
import type {Finding} from '../state.js';
import {PR_BODY_FILE} from '../state.js';
import {summary} from './comment-fixtures.js';
import {fakeEffects, ok} from './fake-effects.js';
import {finding, flowContext} from './fix-world.js';

const NO_RESIDUALS = 'No residuals';

// src/a.ts lines 10-12 are the pull request's; src/same.ts is unchanged.
const DIFF_A = '@@ -9,0 +10,3 @@\n+one\n+two\n+three\n';

const KEPT = finding({
  file: 'src/a.ts',
  id: 'review#7',
  line: 12,
  outcome: 'scope-exceeded',
  severity: 'Major',
  summary: 'A token refresh can race a logout.',
});

const KEPT_ACCEPT: Acceptance = {
  finding: {
    file: KEPT.file,
    id: KEPT.id,
    isSecurity: false,
    line: KEPT.line,
    number: 1,
    severity: KEPT.severity,
    summary: KEPT.summary,
  },
  reason: 'by design',
};

const settled = (
  findings: Finding[],
  {
    everyAccept = [KEPT_ACCEPT],
    headAccepts,
  }: {everyAccept?: Acceptance[]; headAccepts?: Acceptance[]} = {}
) => {
  const context = flowContext(
    fakeEffects({
      onRun: ({args}) => {
        if (args.includes('rev-parse')) return ok(`${'h'.repeat(40)}\n`);

        return ok(args.at(-1) === ':(literal)src/a.ts' ? DIFF_A : '');
      },
    }),
    async () => {
      throw new Error('no model call expected');
    }
  );

  context.state.findings = findings;
  context.state.everyAccept = everyAccept;
  context.state.headAccepts = headAccepts;
  settleLeftovers(context);

  return context.state;
};

const minor = (overrides: Partial<Finding>): Finding =>
  finding({file: 'src/a.ts', line: 10, severity: 'Minor', ...overrides});

describe('a finding on the pull request’s description', () => {
  test('is never listed as left in the code', () => {
    expect(
      settled([
        minor({
          file: PR_BODY_FILE,
          id: 'review#11',
          outcome: 'recorded',
          summary: 'The body claims X.',
        }),
      ]).leftovers
    ).toEqual([]);
  });
});

describe('a requirement-conflict accept', () => {
  const conflict: Acceptance = {
    finding: {
      file: 'src/a.ts',
      id: 'review#9',
      isConflict: true,
      isSecurity: false,
      line: 10,
      number: 2,
      severity: 'Major',
      summary: 'The brief asks for X; the code does Y.',
    },
    reason: 'by design',
  };
  const tagOf = (headAccepts: Acceptance[]) =>
    settled(
      [
        minor({
          id: 'review#10',
          outcome: 'recorded',
          summary: conflict.finding.summary,
        }),
      ],
      {everyAccept: [conflict], headAccepts}
    ).leftovers.map(({tag}) => tag);

  test('recorded on an earlier head does not keep a later Minor it matches', () => {
    expect(tagOf([])).toEqual([REASON_TAGS.anotherRun]);
  });

  test('recorded on this head keeps the Minor it matches', () => {
    expect(tagOf([conflict])).toEqual([REASON_TAGS.kept]);
  });
});

describe('the reason tag of each finding a default-flow run leaves', () => {
  const state = settled([
    finding({id: 'review#1', line: 10, outcome: 'fixed', summary: 'fixed'}),
    finding({id: 'review#2', outcome: 'refuted', summary: 'refuted'}),
    minor({id: 'review#3', outcome: 'recorded', summary: 'authored'}),
    minor({id: 'review#4', line: 11, outcome: 'polish', summary: 'polish'}),
    minor({
      file: 'src/same.ts',
      id: 'review#5',
      outcome: 'recorded',
      summary: 'older',
    }),
    finding({
      file: 'src/a.ts',
      id: 'review#6',
      line: 11,
      outcome: 'protected',
      summary: 'protected',
    }),
    minor({id: 'review#8', outcome: 'scope-exceeded', summary: 'exceeded'}),
    KEPT,
  ]);

  test('lists only the unfixed ones, each with the tag its outcome and authorship give', () => {
    expect(state.leftovers.map(({summary: text, tag}) => [text, tag])).toEqual([
      ['authored', REASON_TAGS.anotherRun],
      ['polish', REASON_TAGS.anotherRun],
      ['older', REASON_TAGS.outOfScope],
      ['protected', REASON_TAGS.outOfScope],
      ['exceeded', REASON_TAGS.outOfScope],
      [KEPT.summary, REASON_TAGS.kept],
    ]);
  });

  const comment = renderComment(
    summary({findings: state.findings, leftovers: state.leftovers})
  );

  test('shows each row’s severity, keys no kept row, and adds no deferred field', () => {
    expect(comment).toContain('- 🔵 **Minor** · authored.<br>');
    expect(comment).toContain(
      '- 🔴 **Major** · A token refresh can race a logout.<br>Kept by decision\n'
    );
    expect(comment).not.toContain(
      'class=audit-scope-exceeded path=src/a.ts line=12'
    );
    expect(comment).not.toContain('deferred=');
  });

  test('closes with the residue step once on an unattended run, and never in a person’s session', () => {
    const unattended = renderComment(
      summary({
        findings: state.findings,
        isUnattended: true,
        leftovers: state.leftovers,
      })
    );

    expect(unattended.split(RESIDUE_NEXT_STEP)).toHaveLength(2);
    expect(comment).not.toContain(RESIDUE_NEXT_STEP);
  });

  test('a kept row yields no residue candidate; every keyed row does', () => {
    const {entries} = attributeBody(
      residueText('', [{authorAssociation: 'OWNER', body: comment}])
    );
    const result = computeCandidates({
      cap: 50,
      cursor: null,
      issues: [],
      keepWindowDays: 14,
      now: new Date('2026-03-01T00:00:00Z'),
      prs: [
        {
          attribution: {entries, keyless: [], keyless_count: 0, malformed: []},
          headRefOid: 'sha',
          mergedAt: '2026-03-01T00:00:00Z',
          number: 1,
        },
      ],
      resolve: () => ({resolution: 'unresolved', resolved_line_text: ''}),
      storeRecords: [],
      suppressionMode: 'content-bound',
    });

    expect(
      result.candidates
        .map(({class: kind, line, path}) => `${kind} ${path}:${line}`)
        .toSorted((left, right) => left.localeCompare(right))
    ).toEqual([
      'audit-polish src/a.ts:11',
      'audit-protected src/a.ts:11',
      'audit-recorded src/a.ts:10',
      'audit-recorded src/same.ts:10',
      'audit-scope-exceeded src/a.ts:10',
    ]);
  });
});

describe('the closing residue step', () => {
  test.each([
    [
      'a leftover with no line',
      {
        leftovers: [
          {class: 'audit-recorded', line: 0, path: 'src/a.ts', summary: 'x'},
        ],
      },
    ],
    [
      'a leftover with no file',
      {
        leftovers: [
          {class: 'audit-prose-unchecked', line: 0, path: '-', summary: 'x'},
        ],
      },
    ],
    [
      'a deferred finding with no line',
      {findings: [finding({line: undefined, outcome: 'deferred'})]},
    ],
    [
      'a leftover whose file breaks the key',
      {
        leftovers: [
          {
            class: 'audit-recorded',
            line: 3,
            path: 'src/a.ts -> src/b.ts',
            summary: 'x',
          },
        ],
      },
    ],
    [
      'a leftover with a negative line',
      {
        leftovers: [
          {class: 'audit-recorded', line: -1, path: 'src/a.ts', summary: 'x'},
        ],
      },
    ],
  ])('%s is not sent to a command that cannot offer it', (_name, left) => {
    const comment = renderComment(summary({...left, isUnattended: true}));

    expect(comment).not.toContain(RESIDUE_NEXT_STEP);
    expect(comment).toContain(UNOFFERED_NEXT_STEP);
    expect(comment).toContain('### Residuals (found, not fixed)');
    expect(comment).not.toContain(NO_RESIDUALS);
  });

  test('is absent when only a kept row is left', () => {
    const comment = renderComment(
      summary({
        isUnattended: true,
        leftovers: [
          {
            class: 'audit-recorded',
            line: 3,
            path: 'src/a.ts',
            severity: 'Major',
            summary: 'kept',
            tag: REASON_TAGS.kept,
          },
        ],
      })
    );

    expect(comment).toContain('Kept by decision');
    expect(comment).not.toContain(RESIDUE_NEXT_STEP);
  });

  test.each([
    [
      'a kept security finding',
      {
        accepted: [
          {
            finding: {
              file: 'src/a.ts',
              id: 'review#9',
              isSecurity: true,
              number: 1,
              severity: 'Major' as const,
              summary: 'secret',
            },
            reason: 'by design',
          },
        ],
      },
    ],
    [
      'an unfixed diverted security finding',
      {findings: [finding({isSecurity: true, outcome: 'recorded'})]},
    ],
  ])('a clean run with %s never says nothing is left', (_kind, overrides) => {
    expect(renderComment(summary(overrides))).not.toContain(NO_RESIDUALS);
  });

  const accept = {
    finding: {
      file: 'src/a.ts',
      id: 'review#3',
      isScopeExceeded: true,
      isSecurity: false,
      line: 4,
      number: 1,
      severity: 'Major' as const,
      summary: 'X races Y.',
    },
    reason: 'by design',
  };

  test('an accepted finding raised again under a new summary shows once', () => {
    const reRaised = finding({
      file: 'src/a.ts',
      id: acceptKey(accept),
      line: 4,
      outcome: 'scope-exceeded',
      severity: 'Major',
      summary: 'X can race Y on logout.',
    });
    const comment = renderComment(
      summary({
        accepted: [accept],
        findings: [reRaised],
        leftovers: [
          {
            class: 'audit-scope-exceeded',
            line: 4,
            path: 'src/a.ts',
            severity: 'Major',
            summary: reRaised.summary,
            tag: REASON_TAGS.kept,
          },
        ],
      })
    );

    expect(comment.split('Kept by decision')).toHaveLength(2);
    expect(comment).toContain('X can race Y on logout.');
  });

  test('an accepted finding a parked run raised again is listed once, under Also unfixed, as kept', () => {
    const comment = renderComment(
      summary({
        accepted: [accept],
        findings: [
          finding({
            file: 'src/a.ts',
            line: 4,
            outcome: 'recorded',
            severity: 'Major',
            summary: 'X races Y.',
          }),
        ],
        verdict: 'parked',
      })
    );

    expect(comment.split('· X races Y.')).toHaveLength(2);
    expect(comment.split('### Also unfixed', 2)[1]).toContain(
      'X races Y.<br>Kept by decision'
    );
  });

  test('a rerun that read the accept as a ruling and did not raise it again still lists it', () => {
    const comment = renderComment(
      summary({
        accepted: [],
        everyAccept: [accept],
        headAccepts: [],
      })
    );

    expect(comment).toContain('X races Y.<br>Kept by decision');
    expect(comment).not.toContain(NO_RESIDUALS);
  });

  test("an earlier head's conflict accept is not listed on a later head", () => {
    const conflict = {
      ...accept,
      finding: {...accept.finding, isConflict: true},
    };
    const comment = renderComment(
      summary({accepted: [], everyAccept: [conflict], headAccepts: []})
    );

    expect(comment).not.toContain('Kept by decision');
  });

  test.each([
    ['this run fixed', {outcome: 'fixed'}],
    ['this run disputed', {outcome: 'disputed'}],
    ['this run now holds as security', {isSecurity: true, outcome: 'recorded'}],
  ] as const)('an accepted finding %s gets no kept row', (_kind, overrides) => {
    const comment = renderComment(
      summary({
        accepted: [accept],
        findings: [
          finding({
            file: 'src/a.ts',
            line: 4,
            severity: 'Major',
            summary: 'X races Y.',
            ...overrides,
          }),
        ],
      })
    );

    expect(comment).not.toContain('X races Y.<br>Kept by decision');
  });

  test('an accepted finding the challenger refuted on the ruling keeps its row', () => {
    const comment = renderComment(
      summary({
        accepted: [accept],
        findings: [
          finding({
            file: 'src/a.ts',
            line: 4,
            outcome: 'refuted',
            severity: 'Major',
            summary: 'X races Y.',
          }),
        ],
      })
    );

    expect(comment).toContain('X races Y.<br>Kept by decision');
  });

  test('is absent when nothing is left', () => {
    expect(renderComment(summary({isUnattended: true}))).not.toContain(
      RESIDUE_NEXT_STEP
    );
  });
});

const details = (rendered: string): string[] =>
  rendered
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^\*\*(?:Impact|Suggested fix):\*\* /.test(line))
    .map((line) => line.replace(/^\*\*([^*]+):\*\* /, '$1: '));

describe('a row', () => {
  test('with no severity is tagged for another audit run', () => {
    expect(
      renderLeftovers([
        {
          class: 'worthiness/drop',
          line: 4,
          path: 'src/a.test.ts',
          summary: 'dup',
        },
      ])
    ).toContain('- 🔵 **Minor** · dup.<br>Would need another audit run <!--');
  });

  test('holds exactly its impact and the review’s fix', () => {
    expect(
      details(
        renderLeftovers([
          {
            class: 'audit-recorded',
            impact: 'a background status kills the fix.',
            line: 83,
            path: 'src/gate.ts',
            severity: 'Minor',
            summary:
              'A held index lock abandons a passing fix. Fix: retry on index.lock.',
          },
        ])
      )
    ).toEqual([
      'Impact: a background status kills the fix.',
      'Suggested fix: retry on index.lock.',
    ]);
  });

  test('with no fix sentence and no failure scenario falls back to the summary', () => {
    expect(
      details(
        renderLeftovers([
          {
            class: 'audit-recorded',
            line: 83,
            path: 'src/gate.ts',
            severity: 'Minor',
            summary: 'A held index lock abandons a fix. The run then stops.',
          },
        ])
      )
    ).toEqual([
      'Impact: The run then stops.',
      'Suggested fix: not given by the review',
    ]);
  });

  test.each([
    [
      'two quoted sentences',
      'prose check (brief): "The gate waits. It then runs." Fix: Cut the second sentence.',
      'prose check (brief): "The gate waits. It then runs."',
      'Impact: not given by the review',
    ],
    [
      'one quoted sentence',
      'prose check (brief): "The gate waits." Fix: Cut it.',
      'prose check (brief): "The gate waits."',
      'Impact: not given by the review',
    ],
    [
      'a quoted sentence that quotes another',
      'prose check (brief): "The page says "Stop. Then go." twice. It repeats." Fix: Cut it to "once".',
      'prose check (brief): "The page says "Stop. Then go." twice. It repeats."',
      'Impact: not given by the review',
    ],
    [
      'a quoted sentence in an older driver’s summary',
      'prose on a driver hunk (brief): "The page says "Stop. Then go." twice. It repeats." Fix: Cut it to "once".',
      'prose on a driver hunk (brief): "The page says "Stop. Then go." twice. It repeats."',
      'Impact: not given by the review',
    ],
    [
      'a quote before the first sentence end',
      'The page says "Stop. Then go." in two places. A reader stops.',
      'The page says "Stop. Then go." in two places.',
      'Impact: A reader stops.',
    ],
    [
      'only the first sentence, when the next one opens with a quote,',
      'The flag is dropped. "strict" no longer applies to tests. Fix: restore it.',
      'The flag is dropped.',
      'Impact: "strict" no longer applies to tests.',
    ],
    [
      'only the first sentence, when a code span holds a lone quote,',
      'The `"` is dropped. Tests read "a". Fix: restore it.',
      'The `"` is dropped.',
      'Impact: Tests read "a".',
    ],
  ])('keeps %s whole in the row', (_name, text, row, impact) => {
    const rendered = renderLeftovers([
      {
        class: 'audit-recorded',
        line: 4,
        path: 'a.md',
        severity: 'Minor',
        summary: text,
      },
    ]);

    expect(rendered).toContain(`- 🔵 **Minor** · ${row}<br>Would need`);
    expect(details(rendered)[0]).toBe(impact);
  });

  test('a row with no severity says its detail was not given by the review', () => {
    expect(
      details(
        renderLeftovers([
          {
            class: 'audit-prose-unchecked',
            line: 0,
            path: '-',
            summary: 'The prose check could not run.',
          },
        ])
      )
    ).toEqual([
      'Impact: not given by the review',
      'Suggested fix: not given by the review',
    ]);
  });

  test('a summary that is only a fix sentence still gives the row a sentence', () => {
    expect(
      renderLeftovers([
        {
          class: 'audit-recorded',
          line: 3,
          path: 'src/a.ts',
          severity: 'Minor',
          summary: 'Fix: guard the null id.',
        },
      ])
    ).toContain(
      '- 🔵 **Minor** · Fix: guard the null id.<br>Would need another audit run'
    );
  });
});

test('an old pull request body under both canonical headings and a new comment are attributed together', () => {
  const oldBody = [
    '## Accepted residuals (recorded, not fixed)',
    '',
    '- **Minor** `src/old.ts:4` an old residual <!-- gaia-debt-key: v1 class=audit-recorded path=src/old.ts line=4 -->',
    '',
    '## Deferred (tracked)',
    '',
    '- **Minor** `src/old.ts:9` an old deferral <!-- gaia-debt-key: v1 class=audit-deferred path=src/old.ts line=9 -->',
    '',
  ].join('\n');
  const comment = `${SUMMARY_MARKER}\n${renderLeftovers([
    {class: 'audit-recorded', line: 2, path: 'src/new.ts', summary: 'new'},
  ])}`;
  const {entries} = attributeBody(
    residueText(oldBody, [{authorAssociation: 'OWNER', body: comment}])
  );

  expect(
    entries.map(({disposition, key}) => [disposition, key.path, key.line])
  ).toEqual([
    ['accept', 'src/old.ts', 4],
    ['defer', 'src/old.ts', 9],
    ['accept', 'src/new.ts', 2],
  ]);
});
