import {expect, test} from 'vitest';
import {runStagesAfterAcceptedPark} from '../accepted-park-stages.js';
import {AuditStop} from '../audit-stop.js';
import {authoredLines} from '../authored-lines.js';
import {applyChallengerReply} from '../challenge.js';
import {
  blockingQuestionsSection,
  hasSecurityQuestion,
} from '../comment-attention.js';
import {deferredSection} from '../comment-deferred.js';
import {unsettledQuestion} from '../finding-notes.js';
import type {FlowSteps} from '../flow-steps.js';
import {settleCarriedLeftovers, settleLeftovers} from '../leftover-settle.js';
import {authoredOpenMinors, unacceptedAuthored} from '../minor-rubric.js';
import {asPriorFinding} from '../parked-minors.js';
import {settleDeferredAgain} from '../re-report.js';
import {leftStandingTag, REASON_TAGS} from '../reason-tags.js';
import type {RecordFinding} from '../record.js';
import {heldRunFindings, recheckFindings} from '../review-scope.js';
import {addFindings} from '../review.js';
import {runReview} from '../run-review.js';
import {reopenDeferredSecurity} from '../run-security.js';
import {findingOutcomes, SUITE_SOURCE} from '../state.js';
import type {Finding, FlowContext} from '../state.js';
import {summary as auditSummary} from './comment-fixtures.js';
import type {FakeEffects} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {
  flowContext,
  finding as newFinding,
  withOwnDiscardedTest,
} from './fix-world.js';

const RE_REPORT = {
  file: 'src/b.ts',
  id: 'review#4',
  severity: 'Major',
  summary: 'again',
};

const carrying = (
  outcome: Finding['outcome'],
  {
    isChallenged = true,
    prior = {},
  }: {isChallenged?: boolean; prior?: Partial<RecordFinding>} = {}
): FlowContext => {
  const context = flowContext(
    fakeEffects({
      onRun: ({args, command}) => {
        if (command === 'ls' || args.includes('diff')) return ok('');

        return args.includes('rev-parse') ?
            ok('head-1\n')
          : fail('missing', 128);
      },
    }),
    async () => {
      throw new Error('no model call expected');
    }
  );

  context.state.tier = {
    ancestor: 'a'.repeat(40),
    isSpecialistSeed: false,
    paths: ['src/b.ts'],
    priorFindings: [
      {
        ...(isChallenged ? {challenged: true} : {}),
        file: 'src/b.ts',
        id: 'review#4',
        outcome,
        severity: 'Major',
        summary: 'carried',
        ...prior,
      },
    ],
    reason: 'delta',
    tier: 'delta',
  };

  return context;
};

test("a carried break of an audit's fix, in a caller the pull request never changed, parks the run", () => {
  const [record] = heldRunFindings([
    newFinding({
      admittedAs: 'fix-break',
      file: 'src/b.ts',
      id: 'review#4',
      line: 40,
      severity: 'Minor',
    }),
  ]);
  const context = carrying('open', {prior: record});

  context.isUnacceptedAuthored = () => false;
  addFindings(context, 'review', [{...RE_REPORT, severity: 'Minor'}]);

  expect(context.state.findings).toEqual([
    expect.objectContaining({admittedAs: 'fix-break'}),
  ]);
  expect(() => {
    settleLeftovers(context);
  }).toThrow('still broken');
});

test('a run an accept ends tags a finding with the reason its record kept', () => {
  const [record] = heldRunFindings([
    newFinding({
      outcome: 'recorded',
      recordedTag: REASON_TAGS.olderThanFix,
    }),
  ]);
  const state = {findings: [], leftovers: []} as Pick<
    FlowContext['state'],
    'findings' | 'leftovers'
  >;

  settleCarriedLeftovers(state, [asPriorFinding(record as RecordFinding)], {
    accepts: [],
    isAuthored: () => true,
  });

  expect(state.leftovers).toMatchObject([{tag: "Older than the audit's fix"}]);
});

test.each([
  ['its record marks it', {sibling: true}, RE_REPORT],
  ['the re-report marks it', {}, {...RE_REPORT, sibling: true}],
])('a carried finding is a sibling when %s', (_kind, marked, entry) => {
  const context = carrying('recorded', {
    prior: {severity: 'Minor', ...marked},
  });

  addFindings(context, 'review', [{...entry, severity: 'Critical'}]);

  // Raised to Critical, so it reopens; the mark keeps an unchanged file alone.
  expect(context.state.findings).toEqual([
    expect.objectContaining({isSibling: true, outcome: 'open'}),
  ]);
  expect(recheckFindings(context.state.findings)).toEqual([
    expect.objectContaining({id: 'review#4', sibling: true}),
  ]);
});

test.each([
  ['names none', 'race-condition', {}],
  ['names another', 'stale-copy', {category: 'stale-copy'}],
])(
  'a carried finding whose re-report %s has the category %s',
  (_kind, category, named) => {
    const context = carrying('open', {prior: {category: 'race-condition'}});

    addFindings(context, 'review', [{...RE_REPORT, ...named}]);

    expect(context.state.findings).toEqual([
      expect.objectContaining({category}),
    ]);
  }
);

test('a re-report adds the files it lists to the finding it repeats', () => {
  const context = carrying('open');

  addFindings(context, 'review', [{...RE_REPORT, fix_files: ['src/a.ts']}]);
  addFindings(context, 'fix-review-1', [
    {...RE_REPORT, fix_files: ['src/c.ts']},
  ]);
  addFindings(context, 'fix-review-2', [RE_REPORT]);

  expect(context.state.findings).toEqual([
    expect.objectContaining({fixFiles: ['src/a.ts', 'src/c.ts']}),
  ]);
});

test('a re-report keeps the files listed before it under the cap, one slot a file', () => {
  const context = carrying('open');
  const others = ['1', '2', '3', '4', '5', '6'].map((name) => `src/${name}.ts`);

  addFindings(context, 'review', [
    {...RE_REPORT, fix_files: ['new: src/x.ts', ...others]},
  ]);
  addFindings(context, 'fix-review-1', [
    {...RE_REPORT, fix_files: ['src/x.ts', 'src/last.ts', 'src/over.ts']},
  ]);

  expect(context.state.findings).toEqual([
    expect.objectContaining({
      fixFiles: ['new: src/x.ts', ...others, 'src/last.ts'],
    }),
  ]);
});

test.each([
  ['only the driver set its verdict', [], undefined],
  ['a challenger ruled on it', ['STANDS'], true],
])('the record when %s', (_kind, replies, challenged) => {
  const context = flowContext(fakeEffects(), async () => {
    throw new Error('no model call expected');
  });
  const ruled = newFinding({challenger: 'stands', id: 'final-gate#1'});

  for (const reply of replies) applyChallengerReply(context, ruled, reply);

  expect(recheckFindings([ruled])[0]?.challenged).toBe(challenged);
});

test.each(findingOutcomes)(
  'a failing test suite with the outcome %s is never handed to a later review',
  (outcome) => {
    expect(
      recheckFindings([newFinding({outcome, source: SUITE_SOURCE})])
    ).toEqual([]);
  }
);

test('the review event counts only the findings no earlier run carried', async () => {
  const context = carrying('fixed');
  const fresh = {file: 'src/c.ts', severity: 'Major', summary: 'new'};

  const {files} = context.effects as FakeEffects;

  files.set(
    `${context.machineryRoot}/.gaia/audit/prompts/review.md`,
    'Review it.'
  );
  context.hasRequirements = false;
  context.call = async () =>
    ({
      isOk: true,
      result: `\`\`\`json\n${JSON.stringify([RE_REPORT, fresh])}\n\`\`\``,
    }) as Awaited<ReturnType<FlowContext['call']>>;

  await expect(
    runReview(context, {label: 'Fix review', step: 'fix-review-1'}, 'a..b')
  ).resolves.toHaveLength(2);

  const logged = [...files.values()].join('');

  expect(logged).toContain('"findings":1');
  expect(logged).toContain('"Major":1');
});

test.each([
  ['fixed', true, []],
  ['scope-exceeded', true, []],
  // Left open, so no run is known to have sent it to a fix.
  ['open', true, ['review#4']],
  // The default audit fixes a Major with no challenger.
  ['fixed', false, ['review#4']],
] as const)(
  'a carried %s Major (challenged: %s) a review re-reports is challenged as %j',
  async (outcome, isChallenged, challenged) => {
    const context = carrying(outcome, {isChallenged});
    const asked: string[] = [];
    const steps = {
      challengeFindings: async (_context, findings) => {
        asked.push(...findings.map((finding) => finding.id));

        throw new AuditStop('parked', 'seen enough');
      },
      runPrReview: async (flowContext_) =>
        addFindings(flowContext_, 'pr-review', [RE_REPORT]),
    } as Partial<FlowSteps> as FlowSteps;

    await expect(runStagesAfterAcceptedPark(context, steps)).rejects.toThrow(
      'seen enough'
    );
    expect(context.state.findings.map((finding) => finding.id)).toEqual([
      'review#4',
    ]);
    expect(asked).toEqual(challenged);
  }
);

const reReportDeferredMinor = (context: FlowContext): void => {
  addFindings(context, 'review', [{...RE_REPORT, severity: 'Minor'}]);
};

test('a carried deferred Minor a review re-reports stays deferred outside the full loop, listed in the deferred rows, never an untracked residual', () => {
  const context = carrying('deferred', {prior: {severity: 'Minor'}});

  reReportDeferredMinor(context);
  expect(context.state.findings).toEqual([
    expect.objectContaining({id: 'review#4', outcome: 'deferred'}),
  ]);

  settleLeftovers(context);
  expect(context.state.leftovers).toEqual([]);
  // Not a leftover, so the summary comment shows it only in the deferred rows.
  expect(deferredSection(context.state.findings).join('\n')).toContain(
    '- 🔵 **Minor** · carried.<br>Would need another audit run <!-- gaia-debt-key: v1 class=audit-deferred path=src/b.ts line=0 -->'
  );
});

test('a carried recorded finding a review re-reports keeps its requirement question, until a raise reopens it', () => {
  const prior = {
    question: 'may old records be dropped?',
    severity: 'Minor',
  } as const;
  const kept = carrying('recorded', {prior});
  const raised = carrying('recorded', {prior});

  reReportDeferredMinor(kept);
  addFindings(raised, 'review', [{...RE_REPORT, severity: 'Critical'}]);

  expect(kept.state.findings[0]?.question).toBe(prior.question);
  expect(raised.state.findings[0]).toMatchObject({outcome: 'open'});
  expect(raised.state.findings[0]?.question).toBeUndefined();
});

test.each(['open', 'fixed'] as const)(
  'a carried %s finding a review re-reports goes back to work without its settled requirement question',
  (outcome) => {
    const context = carrying(outcome, {
      prior: {
        question: 'may old records be dropped?',
        severity: 'Major',
        unsettled: 'no question was recorded',
      },
    });

    addFindings(context, 'review', [{...RE_REPORT, severity: 'Major'}]);

    expect(context.state.findings[0]).toMatchObject({outcome: 'open'});
    expect(context.state.findings[0]?.question).toBeUndefined();
    expect(context.state.findings[0]?.unsettled).toBeUndefined();
  }
);

const DISPUTE = 'dispute: too costly; brief: BRIEF-SILENT';

test.each<[string, Partial<Finding>]>([
  ['a requirement conflict', {challenger: 'requirement-conflict'}],
  ['a dispute the requirements were silent on', {notes: [DISPUTE]}],
])(
  "%s keeps its question when a review re-reports this run's fix",
  (_name, fields) => {
    const context = carrying('fixed');
    const question = 'may old records be dropped?';
    const asked = newFinding({
      file: 'src/b.ts',
      id: 'review#5',
      outcome: 'fixed',
      question,
      ...fields,
    });

    context.state.findings.push(asked);
    addFindings(context, 'fix-review-1', [{...RE_REPORT, id: 'review#5'}]);

    expect(asked.outcome).toBe('open');
    expect(unsettledQuestion(asked)).toBe(question);
  }
);

test('a finding recorded on an unsettled dispute keeps its missing question when carried, until a raise reopens it', () => {
  const [prior] = heldRunFindings([
    newFinding({
      file: RE_REPORT.file,
      id: 'review#4',
      notes: [DISPUTE],
      outcome: 'recorded',
      severity: 'Minor',
    }),
  ]);
  const kept = carrying('recorded', {prior});
  const raised = carrying('recorded', {prior});

  reReportDeferredMinor(kept);
  addFindings(raised, 'review', [{...RE_REPORT, severity: 'Critical'}]);

  expect(kept.state.findings.map(unsettledQuestion)).toEqual([
    'the fixer disputed it and no requirement question was recorded',
  ]);
  expect(raised.state.findings.map(unsettledQuestion)).toEqual([undefined]);
});

// A finding recorded on a dispute with no question, carried into this run by a
// review's re-report.
const carriedDispute = (severity: Finding['severity']): Finding => {
  const [prior] = heldRunFindings([
    newFinding({
      file: RE_REPORT.file,
      id: 'review#4',
      notes: [DISPUTE],
      outcome: 'recorded',
      severity,
    }),
  ]);
  const context = carrying('recorded', {prior});

  reReportDeferredMinor(context);

  const [carried] = context.state.findings;

  if (carried === undefined) throw new Error('nothing was carried');

  return carried;
};

test('a carried dispute no question was recorded for is no security question once its file is marked', () => {
  const marked = {...carriedDispute('Minor'), isSecurity: true};

  expect(hasSecurityQuestion(auditSummary({findings: [marked]}))).toBe(false);
});

test('a carried dispute no question was recorded for is no open requirement question when the run parks on it', () => {
  const stopping = carriedDispute('Major');

  expect(
    blockingQuestionsSection(
      auditSummary({findings: [stopping], stoppingFindings: [stopping]})
    )
  ).toEqual([]);
});

test('a dispute no question was recorded for still says so after a second carry', () => {
  const [again] = heldRunFindings([carriedDispute('Minor')]);
  const context = carrying('recorded', {prior: again});

  reReportDeferredMinor(context);

  expect(context.state.findings.map(unsettledQuestion)).toEqual([
    'the fixer disputed it and no requirement question was recorded',
  ]);
});

test("a carried Minor a review re-reports is retried when its own fix's discarded test marks it as security", () => {
  const context = carrying('open', {prior: {severity: 'Minor'}});

  context.isUnacceptedAuthored = () => true;
  reReportDeferredMinor(context);

  const findings = withOwnDiscardedTest(context.state);

  expect(authoredOpenMinors(context, findings).map(({id}) => id)).toEqual([
    'review#4',
  ]);
});

test('a carried deferred Minor a review re-reports is settled again in the full loop', () => {
  const context = carrying('deferred', {prior: {severity: 'Minor'}});

  context.loop = {isAuthored: () => true, isUnacceptedAuthored: () => true};
  reReportDeferredMinor(context);
  expect(context.state.findings).toEqual([
    expect.objectContaining({id: 'review#4', outcome: 'open'}),
  ]);
});

test.each([
  ['the full loop settles again', settleDeferredAgain],
  ['a security flag reopens', reopenDeferredSecurity],
])('a deferred Minor %s drops its earlier question', (_name, reopen) => {
  const deferred = newFinding({
    outcome: 'deferred',
    question: 'may the schema change?',
    unsettled: 'no question was recorded',
  });

  reopen(deferred);
  expect(deferred.outcome).toBe('open');
  expect(deferred).not.toHaveProperty('question');
  expect(deferred).not.toHaveProperty('unsettled');
});

test.each(['recorded', 'polish'] as const)(
  'a carried %s authored Minor a review re-reports reopens in the full loop, and one off the own lines stays',
  (outcome) => {
    const inLoop = carrying(outcome, {prior: {severity: 'Minor'}});

    inLoop.loop = {isAuthored: () => true, isUnacceptedAuthored: () => true};
    reReportDeferredMinor(inLoop);
    expect(inLoop.state.findings).toEqual([
      expect.objectContaining({id: 'review#4', outcome: 'open'}),
    ]);

    const unauthored = carrying(outcome, {prior: {severity: 'Minor'}});

    unauthored.loop = {
      isAuthored: () => true,
      isUnacceptedAuthored: () => false,
    };
    reReportDeferredMinor(unauthored);
    expect(unauthored.state.findings).toEqual([
      expect.objectContaining({id: 'review#4', outcome}),
    ]);

    const outside = carrying(outcome, {prior: {severity: 'Minor'}});

    reReportDeferredMinor(outside);
    expect(outside.state.findings).toEqual([
      expect.objectContaining({id: 'review#4', outcome}),
    ]);
  }
);

test.each([
  ['recorded', [], 'open'],
  ['polish', [], 'open'],
  ['recorded', ['carried'], 'recorded'],
  ['polish', ['carried'], 'polish'],
] as const)(
  'outside the full loop, a carried %s authored Minor a review re-reports, with accepts of %j, is %s',
  (outcome, accepted, expected) => {
    const context = carrying(outcome, {prior: {severity: 'Minor'}});

    context.state.everyAccept = accepted.map((summary) => ({
      finding: {
        ...newFinding({file: 'src/b.ts', severity: 'Minor', summary}),
        number: 1,
      },
      reason: 'by design',
    }));
    context.isUnacceptedAuthored = unacceptedAuthored(context, () => true);
    reReportDeferredMinor(context);

    expect(context.state.findings).toEqual([
      expect.objectContaining({id: 'review#4', outcome: expected}),
    ]);
  }
);

test.each<[string, Partial<FlowContext>]>([
  [
    'in the full loop',
    {loop: {isAuthored: () => true, isUnacceptedAuthored: () => true}},
  ],
  ['outside the full loop', {isUnacceptedAuthored: () => true}],
])(
  "a carried authored Minor a review re-reports %s keeps its record's fixer notes and failure scenario",
  (_flow, overrides) => {
    const context = carrying('recorded', {
      prior: {
        failure_scenario: 'an empty list throws',
        notes: ['cannot_fix: needs a schema change'],
        severity: 'Minor',
      },
    });

    Object.assign(context, overrides);
    addFindings(context, 'review', [
      {...RE_REPORT, failure_scenario: '', severity: 'Minor'},
    ]);
    expect(context.state.findings).toEqual([
      expect.objectContaining({
        failureScenario: 'an empty list throws',
        notes: [
          'cannot_fix: needs a schema change',
          'carried from an earlier run',
          'declined in an earlier run: settled again',
          're-reported as: again',
        ],
      }),
    ]);
  }
);

test('an authored Minor carried past its scope budget keeps the fixer notes its retry reads', () => {
  const context = carrying('scope-exceeded', {
    prior: {
      notes: ['cannot_fix: scope: needs a change in src/c.ts'],
      severity: 'Minor',
    },
  });

  context.isUnacceptedAuthored = () => true;
  reReportDeferredMinor(context);

  expect(context.state.findings).toEqual([
    expect.objectContaining({
      notes: [
        'cannot_fix: scope: needs a change in src/c.ts',
        'carried from an earlier run',
        'parked past its scope budget: tried again',
        're-reported as: again',
      ],
      outcome: 'open',
    }),
  ]);
});

test("a carried Minor off the own lines a review re-reports outside the full loop keeps none of its record's fixer notes or failure scenario", () => {
  const context = carrying('recorded', {
    prior: {
      failure_scenario: 'an empty list throws',
      notes: ['dispute: polish; brief: BRIEF-SILENT'],
      severity: 'Minor',
    },
  });

  addFindings(context, 'review', [
    {...RE_REPORT, failure_scenario: '', severity: 'Minor'},
  ]);
  expect(context.state.findings).toEqual([
    expect.objectContaining({
      failureScenario: '',
      notes: ['carried from an earlier run', 're-reported as: again'],
    }),
  ]);
});

test('a carried fixed Minor the record raised at a later head reads as authored at that head in the full loop', () => {
  const raisedAt = 'c'.repeat(40);
  const context = carrying('fixed', {
    isChallenged: false,
    prior: {line: 40, raised_at: raisedAt, severity: 'Minor'},
  });

  context.loop = {isAuthored: () => true, isUnacceptedAuthored: () => true};
  reReportDeferredMinor(context);

  const [reopened] = context.state.findings;
  // Line 40 is added only at the head the record names, not at the ancestor.
  const isAuthored = authoredLines({
    ...context,
    effects: fakeEffects({
      onRun: ({args}) =>
        ok(
          args.includes(`${context.base}...${raisedAt}`) ?
            '@@ -39,0 +40 @@\n+added\n'
          : ''
        ),
    }),
  });

  expect(reopened).toEqual(expect.objectContaining({outcome: 'open'}));
  expect(reopened !== undefined && isAuthored(reopened)).toBe(true);
});

test('a carried Minor a review re-reports outside the full loop keeps its raise head, so its tag reads its line there', () => {
  const raisedAt = 'c'.repeat(40);
  const context = carrying('recorded', {
    prior: {line: 40, raised_at: raisedAt, severity: 'Minor'},
  });

  reReportDeferredMinor(context);

  const [reported] = context.state.findings;
  // Line 40 is added only at the head the record names, not at the ancestor.
  const isAuthored = authoredLines({
    ...context,
    effects: fakeEffects({
      onRun: ({args}) =>
        ok(
          args.includes(`${context.base}...${raisedAt}`) ?
            '@@ -39,0 +40 @@\n+added\n'
          : ''
        ),
    }),
  });

  expect(reported?.raisedAt).toBe(raisedAt);
  expect(reported && leftStandingTag(reported, isAuthored)).toBe(
    'Would need another audit run'
  );
});

test.each([
  [1, 'Edge case'],
  [2, 'Needs a design decision'],
  [3, 'Out of scope: needs its own issue'],
  [4, 'Would need another audit run'],
  [5, 'Would need another audit run'],
] as const)(
  'a finding deferred by criterion %i ends its row with %j',
  (criterion, tag) => {
    const rows = deferredSection(
      [
        newFinding({
          deferral: {by: 'judge', criterion, reason: 'later'},
          outcome: 'deferred',
        }),
      ],
      []
    );

    expect(rows.join('\n')).toContain(`<br>${tag} <!-- gaia-debt-key`);
  }
);

test('a deferred finding a narrow run carries without re-reporting keeps its row and debt key', () => {
  const carried: RecordFinding = {
    deferral: {by: 'driver', criterion: 1},
    file: 'src/b.ts',
    id: 'review#4',
    line: 7,
    outcome: 'deferred',
    severity: 'Minor',
    summary: 'carried',
  };
  const section = deferredSection([], [carried]).join('\n');

  expect(section).toContain('class=audit-deferred path=src/b.ts line=7');
  expect(
    deferredSection([newFinding()], [{...carried, id: 'x'}]).length
  ).toBeGreaterThan(0);
  expect(
    deferredSection(
      [{...newFinding(), id: 'review#4', outcome: 'open'}],
      [carried]
    )
  ).toEqual([]);
});

test.each<[string, Partial<Finding>, string | undefined]>([
  [
    "keeps a recorded finding's question",
    {notes: [DISPUTE], question: 'may old records be dropped?'},
    undefined,
  ],
  [
    "says a dispute in this run's notes had no question recorded",
    {notes: [DISPUTE]},
    'the fixer disputed it and no requirement question was recorded',
  ],
  [
    'says a requirement conflict had no question stated',
    {challenger: 'requirement-conflict'},
    'the challenger found a requirement conflict and stated no question',
  ],
  [
    "holds none for an earlier run's dispute",
    {notes: [DISPUTE, 'carried from an earlier run']},
    undefined,
  ],
  [
    'holds none for a dispute on a finding still open',
    {notes: [DISPUTE], outcome: 'open'},
    undefined,
  ],
])('the record %s', (_name, fields, line) => {
  const [record] = heldRunFindings([
    newFinding({outcome: 'recorded', ...fields}),
  ]);

  // Only a question somebody asked is kept as one.
  expect(record?.question).toBe(fields.question);
  expect(record?.unsettled).toBe(line);
});

test('a carried finding whose record holds a superseded dispute shows none as unsettled', () => {
  const context = carrying('recorded', {
    prior: {notes: [DISPUTE], severity: 'Minor'},
  });

  reReportDeferredMinor(context);

  expect(context.state.findings.map(unsettledQuestion)).toEqual([undefined]);
});
