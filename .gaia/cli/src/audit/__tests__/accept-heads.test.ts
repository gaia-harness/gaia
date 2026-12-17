import {describe, expect, test} from 'vitest';
import {recordedImpacts} from '../accept-history.js';
import {settlingAccepts} from '../accept-settle.js';
import type {Acceptance} from '../accept.js';
import {acceptKey} from '../accept.js';
import {descriptionSection} from '../comment-attention.js';
import {renderComment} from '../comment.js';
import {
  isKeptDeferred,
  parkedDescriptionFindings,
  parkedRoute,
} from '../parked-minors.js';
import {publishVerdict} from '../publish.js';
import {finding, summary} from './comment-fixtures.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fakeEffects, ok} from './fake-effects.js';
import {
  contextFor,
  HEAD,
  isGh,
  summary as publishedSummary,
} from './publish-world.js';

const RECORD = `/main/.gaia/local/protected/audit/record-${HEAD}.json`;

const MAJOR: Acceptance = {
  finding: {
    file: 'src/a.ts',
    id: 'review#3',
    isSecurity: false,
    line: 4,
    number: 1,
    severity: 'Major',
    summary: 'X races Y.',
  },
  impact: 'Two writers corrupt the ledger.',
  reason: 'by design',
};

// This run's finding on the accepted defect.
const raised = (overrides: Parameters<typeof finding>[0]) =>
  finding({
    file: MAJOR.finding.file,
    id: 'review#5',
    line: MAJOR.finding.line,
    severity: 'Major',
    summary: MAJOR.finding.summary,
    ...overrides,
  });

const clean = (
  everyAccept: Acceptance[],
  findings: ReturnType<typeof finding>[] = []
): string =>
  renderComment(
    summary({everyAccept, findings, headAccepts: [], verdict: 'clean'})
  );

const github = (call: RunCall): ReturnType<typeof ok> | undefined => {
  if (isGh(call, 'repo', 'view')) return ok('o/r\n');

  if (isGh(call, 'pr', 'view')) return ok(`${HEAD}\n`);

  return undefined;
};

const publishedRecord = (
  overrides: Parameters<typeof publishedSummary>[0]
): FakeEffects => {
  const effects = fakeEffects({onRun: github});

  publishVerdict(contextFor(effects), publishedSummary(overrides));

  return effects;
};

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

    expect(comment.split('X races Y. Kept by decision')).toHaveLength(2);
    expect(comment).toContain('**Critical**');
  });
});

describe('an accept whose cited file changed since its head', () => {
  const moved = {...MAJOR, isLocationChanged: true as const};

  test('keeps its row when this run raised it again and refuted it', () => {
    expect(
      clean(
        [moved],
        [
          raised({
            outcome: 'refuted',
            refutation: {by: 'Challenger', reason: 'The accept rules it.'},
          }),
        ]
      )
    ).toContain('X races Y. Kept by decision');
  });

  test('does not settle a deferred finding the parked run raised at this head', () => {
    expect(
      isKeptDeferred({everyAccept: [moved], headAccepts: []})(
        raised({outcome: 'deferred', severity: 'Minor'})
      )
    ).toBe(true);
  });

  test('leaves that deferred finding a keyed row and no kept row', () => {
    const comment = clean(
      [moved],
      [raised({outcome: 'deferred', severity: 'Minor'})]
    );

    expect(comment).toContain('class=audit-deferred');
    expect(comment).not.toContain('Kept by decision');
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

  test('a Minor shows no severity and folds its impact and suggested fix', () => {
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

    expect(comment).toMatch(/^- `PR body:\d+` The body names the old flag\.$/m);
    expect(comment).not.toContain('**Minor**');
    expect(comment).toContain('Suggested fix: name the new one.');
    expect(comment).not.toContain('Full finding');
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
    expect(comment).toContain('The body claims X. Kept by decision');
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
    ).toContain('The body claims a compatible migration. Kept by decision');
  });
});

describe('the clean record a person’s accepts ended', () => {
  test('keeps each accepted finding’s impact for a later head', () => {
    const effects = publishedRecord({accepted: [MAJOR], verdict: 'clean'});

    expect(
      recordedImpacts({effects, mainRoot: '/main', pr: 12}, HEAD).get(
        'review#3'
      )
    ).toBe(MAJOR.impact);
  });
});

describe('the parked run’s flow', () => {
  test.each([
    ['loop', 'loop'],
    ['default', 'default'],
  ] as const)('a record routed %s reads back as %s', (route, expected) => {
    const effects = publishedRecord({verdict: 'parked'});

    effects.files.set(
      RECORD,
      JSON.stringify({
        ...(JSON.parse(effects.files.get(RECORD) ?? '{}') as object),
        route,
      })
    );

    expect(
      parkedRoute({effects, mainRoot: '/main', pr: 12, preAuditHead: HEAD})
    ).toBe(expected);
  });
});

describe('a review that echoes an accept’s key on another defect', () => {
  test('fixing that defect leaves the accepted one’s kept row', () => {
    const scoped = {
      ...MAJOR,
      finding: {...MAJOR.finding, isScopeExceeded: true},
    };

    expect(
      clean(
        [scoped],
        [
          raised({
            id: acceptKey(scoped) ?? '',
            outcome: 'fixed',
            severity: 'Critical',
            summary: 'Z leaks.',
          }),
        ]
      )
    ).toContain('X races Y. Kept by decision');
  });
});

describe('a moved over-budget accept the run refuted under its echoed key', () => {
  test('keeps its row though the review reworded the summary', () => {
    const scoped = {
      ...MAJOR,
      finding: {...MAJOR.finding, isScopeExceeded: true},
      isLocationChanged: true as const,
    };

    expect(
      clean(
        [scoped],
        [
          raised({
            id: acceptKey(scoped) ?? '',
            outcome: 'refuted',
            refutation: {by: 'Challenger', reason: 'The accept rules it.'},
            summary: 'X can race Y under load.',
          }),
        ]
      )
    ).toContain('X races Y. Kept by decision');
  });
});

describe('an accept whose cited file changed, as a settling accept', () => {
  test('settles nothing, so the run judges the finding again', () => {
    expect(
      settlingAccepts({
        everyAccept: [{...MAJOR, isLocationChanged: true}],
        headAccepts: [],
      })
    ).toEqual([]);
  });
});

describe('a description finding a narrow run carried', () => {
  test('is listed with this run’s own', () => {
    expect(
      descriptionSection(summary({verdict: 'clean'}), [
        {
          file: 'PR body',
          id: 'review#4',
          outcome: 'recorded',
          severity: 'Major',
          summary: 'The body claims a compatible migration.',
        },
      ]).join('\n')
    ).toContain('The body claims a compatible migration.');
  });
});

describe('the parked run’s description findings', () => {
  test('come back under their recorded outcome', () => {
    const effects = publishedRecord({verdict: 'parked'});
    const record = JSON.parse(effects.files.get(RECORD) ?? '{}') as {
      findings?: unknown[];
    };

    effects.files.set(
      RECORD,
      JSON.stringify({
        ...record,
        findings: [
          ...(record.findings ?? []),
          {
            file: 'PR body',
            id: 'review#4',
            outcome: 'recorded',
            severity: 'Major',
            summary: 'The body claims a compatible migration.',
          },
        ],
      })
    );

    expect(
      parkedDescriptionFindings({
        effects,
        mainRoot: '/main',
        pr: 12,
        preAuditHead: HEAD,
      })
    ).toMatchObject([{file: 'PR body', id: 'review#4', outcome: 'recorded'}]);
  });
});
