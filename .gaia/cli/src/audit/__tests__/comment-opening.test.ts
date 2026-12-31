/** When the sentence under the heading gives the reason a run stopped, and what it then says about the findings. */
import {describe, expect, test} from 'vitest';
import type {AuditSummary} from '../comment.js';
import {renderComment} from '../comment.js';
import {redirectFinding} from '../direction-check.js';
import {publishVerdict} from '../publish.js';
import type {Finding} from '../state.js';
import {finding, prosePlan, summary} from './comment-fixtures.js';
import {fakeEffects, ok} from './fake-effects.js';
import {contextFor, FOLDER, isGh} from './publish-world.js';

const NO_PROBLEM = 'It found no problem that blocks the merge.';

const RERUN_OFFER = 'The session that ran the audit offers to run it again.';

const ASKS = 'The session that ran the audit asks what to do next.';

const parked = (overrides: Partial<AuditSummary> = {}): AuditSummary =>
  summary({
    isUnfinishedOnly: true,
    reason: 'CI did not finish',
    reviewedHead: 'c'.repeat(40),
    verdict: 'parked',
    ...overrides,
  });

// The sentence under the heading, the summary's fourth line.
const opening = (text: string): string => text.split('\n', 4)[3] ?? '';

describe('a park with no finding to accept', () => {
  test('says nothing blocks the merge when the review ran and nothing serious stands', () => {
    expect(
      opening(
        renderComment(
          parked({
            findings: [
              finding({outcome: 'recorded', severity: 'Minor'}),
              finding({id: 'F2'}),
              finding({id: 'F3', outcome: 'refuted'}),
            ],
          })
        )
      )
    ).toBe(`CI did not finish. ${NO_PROBLEM} ${RERUN_OFFER}`);
  });

  test.each<[string, Partial<AuditSummary>]>([
    ['no review ran', {reviewedHead: undefined}],
    ['the park is of a kind nobody marked', {isUnfinishedOnly: undefined}],
    [
      'a Critical still stands',
      {findings: [finding({outcome: 'open', severity: 'Critical'})]},
    ],
    ['a Major still stands', {findings: [finding({outcome: 'open'})]}],
    [
      "a Major the audit's own fix broke is left recorded",
      {
        findings: [
          finding({
            admittedAs: 'fix-break',
            outcome: 'recorded',
            severity: 'Major',
          }),
        ],
      },
    ],
    [
      'a Minor security finding still stands',
      {
        findings: [
          finding({isSecurity: true, outcome: 'recorded', severity: 'Minor'}),
        ],
      },
    ],
    [
      'a fixed finding lost its security test',
      {findings: [finding({discardedTestTargets: ['F1'], isSecurity: true})]},
    ],
    [
      'a Major is left as a residual',
      {
        leftovers: [
          {
            class: 'audit-recorded',
            line: 3,
            path: 'src/b.ts',
            severity: 'Major',
            summary: 'It breaks.',
            tag: 'Out of scope: needs its own issue',
          },
        ],
      },
    ],
  ])('leaves that sentence out when %s', (_case, overrides) => {
    expect(opening(renderComment(parked(overrides)))).toBe(
      `CI did not finish. ${RERUN_OFFER}`
    );
  });
});

const blocking = finding({id: 'B1', outcome: 'open'});

const COULD_NOT_FIX =
  '1 Major problem blocks the merge. The audit could not fix it.';

const redirected = (overrides: Partial<Finding> = {}): Finding => {
  const target = finding({id: 'B1', outcome: 'open', ...overrides});

  redirectFinding(target, {approach: 'trim only on save'});

  return target;
};

// Publishes a park on `blocking` while GitHub reports `prHead`: `file` is the
// comment read back.
const commentAt = (
  prHead: string,
  overrides: Partial<AuditSummary> = {},
  file = 'pr-comment.md'
): string => {
  const effects = fakeEffects({
    onRun: (call) => {
      if (isGh(call, 'repo', 'view'))
        return ok('o/r\thttps://github.com/o/r\n');

      return isGh(call, 'pr', 'view') ? ok(`${prHead}\n`) : undefined;
    },
  });

  publishVerdict(
    contextFor(effects),
    parked({
      findings: [blocking],
      head: 'a'.repeat(40),
      reason: 'a confirmed Major was left open: B1',
      stoppingFindings: [blocking],
      ...overrides,
    })
  );

  return effects.files.get(`${FOLDER}/${file}`) ?? '';
};

describe('a park on findings', () => {
  test('gives no reason when the rows say it all', () => {
    expect(
      opening(
        renderComment(
          parked({
            findings: [blocking],
            reason: 'a confirmed Major was left open: B1',
            stoppingFindings: [blocking],
          })
        )
      )
    ).toBe(`${COULD_NOT_FIX} ${ASKS}`);
  });

  test('gives the reason when the judge directed a different repair', () => {
    const target = redirected();

    expect(
      opening(
        renderComment(
          parked({
            findings: [target],
            reason: 'the judge redirected B1: trim only on save',
            stoppingFindings: [target],
          })
        )
      )
    ).toBe(
      `${COULD_NOT_FIX} The judge redirected B1: trim only on save. ${ASKS}`
    );
  });

  test('keeps the repair out when the redirected finding is a security one', () => {
    const target = redirected({isSecurity: true});

    expect(
      renderComment(
        parked({
          findings: [target],
          reason: 'the judge redirected B1: trim only on save',
          stoppingFindings: [target],
        })
      )
    ).not.toContain('trim only on save');
  });

  test.each([
    [
      'gives the reason under the finding',
      {},
      '\n\nThe judge redirected B1: trim only on save.\n\n**What you can do**',
      true,
    ],
    [
      'keeps the repair of a security finding out',
      {isSecurity: true},
      'trim only on save',
      false,
    ],
  ])(
    "an unattended park comment on a judge's different repair %s",
    (_case, overrides, text, isShown) => {
      const target = redirected(overrides);
      const comment = commentAt(
        'a'.repeat(40),
        {
          findings: [target],
          isUnattended: true,
          reason: 'the judge redirected B1: trim only on save',
          stoppingFindings: [target],
        },
        'park-comment.md'
      );

      expect(comment).toContain('**What you can do**');
      expect(comment.includes(text)).toBe(isShown);
    }
  );

  test('gives the reason when the pull request head moved, so nothing can be accepted', () => {
    expect(opening(commentAt('c'.repeat(40)))).toBe(
      `${COULD_NOT_FIX} A confirmed Major was left open: B1; the PR head ccccccccc is not the audited head, so no stopping finding is listed to accept: run the audit again once the PR head is the audited head. ${RERUN_OFFER}`
    );
  });

  test.each([
    [
      'the judge parked the finding',
      'the judge parked B1: every repair breaks the contract',
      'The judge parked B1: every repair breaks the contract.',
    ],
    [
      'the judge parked a security finding',
      'the judge parked a security finding (reasoning recorded locally)',
      'The judge parked a security finding (reasoning recorded locally).',
    ],
  ])('gives the reason when %s', (_case, reason, sentence) => {
    expect(
      opening(
        renderComment(
          parked({
            findings: [blocking],
            isReasonShown: true,
            reason,
            stoppingFindings: [blocking],
          })
        )
      )
    ).toBe(`${COULD_NOT_FIX} ${sentence} ${ASKS}`);
  });

  test('says the head moved without the repair when a security finding was redirected', () => {
    const target = redirected({isSecurity: true});
    const text = commentAt('c'.repeat(40), {
      findings: [target],
      reason: 'the judge redirected B1: trim only on save',
      stoppingFindings: [target],
    });

    expect(opening(text)).toContain(
      'The PR head ccccccccc is not the audited head, so no stopping finding is listed to accept'
    );
    expect(text).not.toContain('trim only on save');
  });

  test('stays as it is when the head did not move or could not be read', () => {
    expect(opening(commentAt('a'.repeat(40)))).toBe(`${COULD_NOT_FIX} ${ASKS}`);
    expect(opening(commentAt(''))).toBe(`${COULD_NOT_FIX} ${ASKS}`);
  });

  test.each<[string, Partial<AuditSummary>, string]>([
    [
      'a clean run',
      {isUnfinishedOnly: undefined, reason: '', verdict: 'clean'},
      `The PR head ccccccccc is not the audited head. ${NO_PROBLEM} ${RERUN_OFFER}`,
    ],
    [
      'a park whose reason blocks nothing',
      {reason: 'CI did not finish'},
      `CI did not finish; the PR head ccccccccc is not the audited head. ${NO_PROBLEM} ${RERUN_OFFER}`,
    ],
    [
      'a park whose reason blocks the merge',
      {isUnfinishedOnly: undefined, reason: 'final gate: e2e'},
      `Final gate: e2e; the PR head ccccccccc is not the audited head. ${RERUN_OFFER}`,
    ],
  ])(
    'a moved head keeps what %s says about the merge',
    (_case, overrides, expected) => {
      expect(
        opening(
          commentAt('c'.repeat(40), {
            findings: [],
            stoppingFindings: [],
            ...overrides,
          })
        )
      ).toBe(expected);
    }
  );

  test('numbers no finding when the head moved, since no accept line takes one', () => {
    const second = finding({id: 'B2', line: 9, outcome: 'open'});
    const both = {
      findings: [blocking, second],
      isUnattended: true,
      stoppingFindings: [blocking, second],
    };

    expect(commentAt('a'.repeat(40), both)).toContain('Finding 2');
    expect(commentAt('c'.repeat(40), both)).not.toContain('Finding 2');
  });
});

describe('an interrupted run', () => {
  const NO_VERDICT =
    'The audit was interrupted before it finished, so there is no verdict.';

  test.each([
    ['the distiller hit a rate limit', ' The distiller hit a rate limit.'],
    ['', ''],
  ])('adds the reason %j after the fixed sentence', (reason, shown) => {
    expect(
      opening(renderComment(summary({reason, verdict: 'interrupted'})))
    ).toBe(`${NO_VERDICT}${shown}`);
  });
});

describe('a clean run', () => {
  test('that settled without a review says so in place of what it fixed', () => {
    const text = renderComment(
      summary({
        findings: [],
        tier: {
          ancestor: 'c'.repeat(40),
          isSpecialistSeed: false,
          paths: [],
          priorFindings: [],
          reason: '',
          tier: 'settled',
        },
      })
    );

    expect(opening(text)).toMatch(
      /^The changes since the clean audit of ccccccccc needed no new review\./
    );
    expect(opening(text)).not.toContain('The audit fixed');
  });

  test('does not say nothing is left when the description holds a finding', () => {
    const text = renderComment(
      summary({
        findings: [
          finding({
            file: 'PR body',
            outcome: 'recorded',
            requirement: {id: 'Q1', text: 'The body says what was seen.'},
          }),
        ],
      })
    );

    expect(opening(text)).toBe('The audit fixed no problem.');
    expect(text).toContain('### In the pull request description');
    expect(text).toContain('**Requirement:** "The body says what was seen."');
  });
});

const rerun = (overrides: Partial<AuditSummary> = {}): string =>
  renderComment(
    parked({
      tier: {
        ancestor: 'c'.repeat(40),
        isSpecialistSeed: false,
        paths: [],
        priorFindings: [
          {
            file: 'src/b.ts',
            id: 'P1',
            line: 7,
            outcome: 'recorded',
            severity: 'Major',
            summary: 'It still breaks.',
          },
          {
            file: 'src/b.ts',
            id: 'P2',
            line: 9,
            outcome: 'fixed',
            severity: 'Major',
            summary: 'It was fixed.',
          },
        ],
        reason: 'prose only',
        tier: 'prose',
      },
      ...overrides,
    })
  );

describe('a prose-only rerun that parks', () => {
  test('labels a test row the run started with as carried, not new', () => {
    const row = {
      class: 'worthiness-remove',
      line: 3,
      path: 'src/x.test.ts',
      summary: 'adds: it proves nothing',
      test: {fullName: 'adds', signal: 'abc'},
    };

    expect(rerun({leftovers: [row]})).toContain('<br>New');
    expect(rerun({leftovers: [row], seededTestRows: [row]})).not.toContain(
      '<br>New'
    );
  });

  test('never calls a finding with no file new when the earlier record holds a row with none', () => {
    const fileless = finding({file: '', id: 'F9', line: undefined});
    const text = (path: string): string =>
      renderComment(
        parked({
          findings: [{...fileless, outcome: 'open'}],
          stoppingFindings: [fileless],
          tier: {
            ancestor: 'c'.repeat(40),
            isSpecialistSeed: false,
            leftovers: [
              {class: 'audit-recorded', line: 0, path, summary: 'Old.'},
            ],
            paths: [],
            priorFindings: [],
            reason: 'prose only',
            tier: 'prose',
          },
        })
      );

    expect(text('src/a.ts')).toContain('<br>New');
    expect(text('-')).not.toContain('<br>New');
  });

  test('calls a failing check new when the earlier record holds another check of the same first word', () => {
    const failing = finding({
      file: 'Vitest and Playwright',
      id: 'ci#2',
      line: undefined,
      source: 'ci',
    });
    const text = (file: string): string =>
      rerun({
        findings: [{...failing, outcome: 'open'}],
        stoppingFindings: [failing],
        tier: prosePlan([
          {
            file,
            id: 'ci#1',
            outcome: 'fixed',
            severity: 'Critical',
            summary: 'Old.',
          },
        ]),
      });

    expect(text('Vitest (.gaia/cli)')).toContain('<br>New');
    expect(text(failing.file)).not.toContain('<br>New');
  });

  test('compares cited files, not their spelling, before labelling a row', () => {
    const raised = finding({file: 'src/a.ts', id: 'F9'});
    const text = renderComment(
      parked({
        findings: [{...raised, outcome: 'open'}],
        leftovers: [
          {
            class: 'audit-recorded',
            line: 4,
            path: 'src/a.ts',
            summary: 'Old.',
          },
        ],
        stoppingFindings: [raised],
        tier: {
          ancestor: 'c'.repeat(40),
          isSpecialistSeed: false,
          paths: [],
          priorFindings: [
            {
              file: './src/a.ts:12',
              id: 'P1',
              line: 4,
              outcome: 'fixed',
              severity: 'Major',
              summary: 'Old.',
            },
          ],
          reason: 'prose only',
          tier: 'prose',
        },
      })
    );

    expect(text).not.toContain('<br>New');
    expect(text).toContain('<br>Carried');
  });

  test('lists what the earlier run left unfixed and does not say nothing blocks', () => {
    const text = rerun();

    expect(opening(text)).toBe(`CI did not finish. ${RERUN_OFFER}`);
    expect(text).toContain(
      '### Also unfixed\n\n- 🔴 **Major** · It still breaks.<br>Carried'
    );
    expect(text).not.toContain('It was fixed.');
  });

  test('gives a finding on the description no reason, this run or carried', () => {
    const text = renderComment(
      parked({
        findings: [
          finding({
            file: 'PR body',
            id: 'F1',
            line: undefined,
            outcome: 'recorded',
            summary: 'It names the wrong flag.',
          }),
        ],
        isAuthored: () => false,
        tier: {
          ancestor: 'c'.repeat(40),
          isSpecialistSeed: false,
          paths: [],
          priorFindings: [
            {
              file: 'PR body',
              id: 'P1',
              outcome: 'recorded',
              severity: 'Major',
              summary: 'It omits a step.',
            },
          ],
          reason: 'prose only',
          tier: 'prose',
        },
      })
    );

    expect(text).toContain('It names the wrong flag.');
    expect(text).toContain('It omits a step.');
    expect(text).not.toContain('Out of scope');
    expect(text).not.toContain('Would need another audit run');
  });

  test('does not say nothing blocks when a security finding keeps the earlier rows out', () => {
    const text = rerun({
      findings: [finding({id: 'F9', isSecurity: true, outcome: 'fixed'})],
    });

    expect(text).not.toContain('It still breaks.');
    expect(text).not.toContain(NO_PROBLEM);
  });

  test('lists it once when a person accepted it or a residual row holds it', () => {
    const accepted = rerun({
      accepted: [
        {
          finding: {
            file: 'src/b.ts',
            id: 'P1',
            isSecurity: false,
            line: 7,
            number: 1,
            severity: 'Major',
            summary: 'It still breaks.',
          },
          reason: 'by design',
        },
      ],
    });
    const settled = rerun({
      leftovers: [
        {
          class: 'audit-recorded',
          line: 7,
          path: 'src/b.ts',
          severity: 'Major',
          summary: 'It still breaks.',
          tag: 'Would need another audit run',
        },
      ],
    });

    for (const text of [accepted, settled]) {
      expect(text.split('It still breaks.')).toHaveLength(2);
      expect(text).not.toContain('### Also unfixed');
    }
  });
});

test('an unfixed finding a person accepted says it was kept, beside another that blocks', () => {
  const raised = finding({
    file: 'src/b.ts',
    id: 'F2',
    line: 7,
    outcome: 'scope-exceeded',
    summary: 'It was accepted.',
  });
  const stopping = finding({outcome: 'open', summary: 'It blocks.'});
  const text = renderComment(
    parked({
      accepted: [
        {
          finding: {
            file: 'src/b.ts',
            id: 'F2',
            isSecurity: false,
            line: 7,
            number: 1,
            severity: 'Major',
            summary: 'It was accepted.',
          },
          reason: 'by design',
        },
      ],
      findings: [stopping, raised],
      stoppingFindings: [stopping],
    })
  );

  expect(text).toContain('It was accepted.<br>Kept by decision\n');
  expect(text.split('It was accepted.')).toHaveLength(2);
});

test('a disputed finding the run stopped on is listed as blocking, with why it was disputed, and not as refuted', () => {
  const stopping = finding({
    outcome: 'disputed',
    refutation: {by: 'Requirements', reason: 'the issue asks for it'},
    summary: 'It blocks.',
  });
  const text = renderComment(
    parked({findings: [stopping], stoppingFindings: [stopping]})
  );

  expect(text).toContain(
    '### Blocking the merge\n\n- 🔴 **Major** · It blocks.<br>Requirements: the issue asks for it.\n'
  );
  expect(text).not.toContain('### Refuted');
  expect(text.split('It blocks.')).toHaveLength(2);
});
