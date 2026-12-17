/** What the rerun after a cut-short park's accepts does with the findings that park left standing. */
import {describe, expect, test} from 'vitest';
import {renderComment} from '../comment.js';
import {thisRunNotes} from '../finding-notes.js';
import type {FixOutcome} from '../fix.js';
import type {FlowSteps} from '../flow-steps.js';
import {authoredOpenMinors, unacceptedAuthored} from '../minor-rubric.js';
import {parkedStanding} from '../parked-minors.js';
import {dropReRaised, foldTriedMinors} from '../re-raised-minors.js';
import type {AuditRecord, RecordFinding} from '../record.js';
import {recheckFindings} from '../review-scope.js';
import {addFindings} from '../review.js';
import {runStagesAfterAcceptedPark} from '../run.js';
import type {Finding, FlowContext} from '../state.js';
import {isFixerNote} from '../state.js';
import {RECORD} from './accept-heads-world.js';
import {summary} from './comment-fixtures.js';
import {fakeEffects, ok} from './fake-effects.js';
import {finding, flowContext, withOwnDiscardedTest} from './fix-world.js';
import {BASE} from './park-accept-world.js';
import {HEAD} from './publish-world.js';

const NO_FIX: FixOutcome = {
  after: 'h',
  before: 'h',
  heldOut: [],
  isCommitted: false,
};

const STANDING: RecordFinding = {
  file: 'src/a.ts',
  id: 'review#2',
  line: 5,
  outcome: 'recorded',
  raised_at: HEAD,
  severity: 'Minor',
  summary: 'a recorded nit',
};

const raisedAgain = (file = 'src/own.ts'): Finding =>
  finding({
    file,
    id: 'pr-review#1',
    line: 5,
    raisedAt: HEAD,
    severity: 'Minor',
    summary: STANDING.summary,
  });

// The rerun over a park whose record holds `findings`. Lines in src/own.ts are
// the pull request's own.
const rerun = async (
  findings: readonly RecordFinding[],
  {
    isUnattendedAutonomy = false,
    leftovers = [],
    prReview = [],
    ...overrides
  }: Partial<FlowSteps> & {
    isUnattendedAutonomy?: boolean;
    leftovers?: NonNullable<AuditRecord['leftovers']>;
    prReview?: Finding[];
  } = {}
): Promise<{context: FlowContext; fixed: string[]}> => {
  const effects = fakeEffects({onRun: () => ok('')});
  const context = flowContext(
    effects,
    async () => {
      throw new Error('no model call');
    },
    {isUnattendedAutonomy, pr: 12, preAuditHead: HEAD}
  );
  const fixed: string[] = [];

  context.isUnacceptedAuthored = unacceptedAuthored(
    context,
    ({file}) => file === 'src/own.ts'
  );
  effects.files.set(
    RECORD,
    JSON.stringify({
      audit_folder: '/audit',
      base: BASE,
      driver: '/main/.gaia/cli/gaia',
      findings,
      head: HEAD,
      leftovers,
      pr: 12,
      reason: 'the judge parked review#1',
      route: 'specialist',
      route_reason: 'asked for',
      schema: 1,
      verdict: 'parked',
      written_at: '2026-12-09T00:00:00.000Z',
    })
  );

  const steps = {
    challengeFindings: async () => {},
    repairFinalGate: async () => NO_FIX,
    runFix: async (_context, _label, targets) => {
      for (const target of targets) {
        fixed.push(target.id);
        target.outcome = 'fixed';
      }

      return NO_FIX;
    },
    runOracles: async () => '',
    runProseCheck: async () => undefined,
    runPrReview: async ({state}) => {
      state.findings.push(...prReview);

      return prReview;
    },
    runWorthiness: async () => {},
    waitForCi: async () => ({kind: 'green'}),
    ...overrides,
  } as Partial<FlowSteps> as FlowSteps;

  await runStagesAfterAcceptedPark(context, steps).catch((error: unknown) => {
    context.state.routeReason = String(error);
  });

  return {context, fixed};
};

// The rerun of a park that left `prior`, whose PR review raises that defect
// again as `raise`.
const raiseOver = async (
  prior: Partial<RecordFinding>,
  raise: Partial<Finding>
): ReturnType<typeof rerun> =>
  rerun([{...STANDING, file: 'src/own.ts', ...prior}], {
    prReview: [{...raisedAgain(), ...raise}],
  });

// A PR review that raises one Minor through the run's own numbering.
const raising = (file: string, text: string): Partial<FlowSteps> => ({
  runPrReview: async (context) =>
    addFindings(context, 'pr-review', [
      {file, severity: 'Minor', summary: text},
    ]),
});

const comment = ({state: {findings, leftovers}}: FlowContext): string =>
  renderComment(summary({findings, leftovers, verdict: 'clean'}));

describe('the rerun after a cut-short park’s accepts', () => {
  test.each([
    ['recorded', 'Minor'],
    ['polish', 'Minor'],
    ['open', 'Minor'],
    ['protected', 'Minor'],
    ['scope-exceeded', 'Minor'],
    ['recorded', 'Major'],
  ] as const)(
    'lists a %s %s the park left standing with its key row',
    async (outcome, severity) => {
      const {context, fixed} = await rerun([{...STANDING, outcome, severity}]);

      expect(fixed).toEqual([]);
      expect(comment(context)).toContain('a recorded nit');
      expect(comment(context)).toContain(
        `gaia-debt-key: v1 class=audit-${outcome === 'open' ? 'recorded' : outcome} path=src/a.ts line=5`
      );
    }
  );

  test('fixes a Minor on the own lines that no fix tried, and leaves one a fixer declined', async () => {
    const {context, fixed} = await rerun([
      {...STANDING, file: 'src/own.ts', id: 'review#3', outcome: 'open'},
      {
        ...STANDING,
        file: 'src/own.ts',
        id: 'review#4',
        notes: ['cannot_fix: needs a schema change'],
        summary: 'a declined nit',
      },
    ]);

    expect(fixed).toEqual(['review#3']);
    expect(comment(context)).toContain('a declined nit');
    expect(comment(context)).not.toContain('a recorded nit');
  });

  test('keeps the parked record’s other leftovers and its PR body finding, less one this run raises itself', async () => {
    const worthiness = {
      class: 'worthiness/fix',
      line: 0,
      path: '-',
      summary: 'a worthiness leftover',
    };
    const {context} = await rerun(
      [
        {
          ...STANDING,
          file: 'PR body',
          id: 'pr-body#1',
          line: undefined,
          summary: 'a description nit',
        },
      ],
      {leftovers: [worthiness]}
    );

    expect(context.state.leftovers).toEqual([worthiness]);
    expect(context.state.findings.map(({id}) => id)).toEqual(['pr-body#1']);
    expect(comment(context)).toContain('a description nit');

    const {context: reRaised} = await rerun([], {
      leftovers: [worthiness],
      runWorthiness: async ({state}) => {
        state.leftovers.push(worthiness);
      },
    });

    expect(reRaised.state.leftovers).toEqual([worthiness]);
  });

  test('keeps a PR body finding whose number the PR review would give again, and one entry when it raises the same', async () => {
    const onBody: RecordFinding = {
      ...STANDING,
      file: 'PR body',
      id: 'pr-review#1',
      line: undefined,
      summary: 'a description nit',
    };
    const {context} = await rerun([onBody], raising('src/b.ts', 'another nit'));
    const {context: same} = await rerun(
      [onBody],
      raising('PR body', onBody.summary)
    );

    expect(
      context.state.findings.map(({id, summary: text}) => [id, text])
    ).toEqual([
      ['pr-review#1', 'a description nit'],
      ['pr-review#2', 'another nit'],
    ]);
    expect(same.state.findings.map(({id}) => id)).toEqual(['pr-review#2']);
  });

  test('lists one the PR review raises again once', async () => {
    const {context} = await rerun([STANDING], {
      prReview: [raisedAgain('src/a.ts')],
    });

    expect(context.state.leftovers).toHaveLength(1);
  });

  test.each([
    ['an open prose-check one', {id: 'prose-check#1', outcome: 'open'}],
    ['a recorded one', {outcome: 'recorded'}],
  ] as const)(
    'fixes %s on the own lines that the PR review raises again',
    async (_name, prior) => {
      const {context, fixed} = await rerun(
        [{...STANDING, file: 'src/own.ts', ...prior}],
        {
          prReview: [raisedAgain()],
        }
      );

      expect(fixed).toEqual(['pr-review#1']);
      expect(context.state.leftovers).toEqual([]);
    }
  );

  test.each([
    ['unattended, keeps the carried one', true, []],
    ['attended, fixes the raise', false, ['pr-review#1']],
  ] as const)(
    'a protected one on the own lines the PR review raises again: %s',
    async (_name, isUnattendedAutonomy, expected) => {
      const {context, fixed} = await rerun(
        [{...STANDING, file: 'src/own.ts', outcome: 'protected'}],
        {isUnattendedAutonomy, prReview: [raisedAgain()]}
      );

      expect(fixed).toEqual(expected);
      expect(context.state.findings).toHaveLength(1);
    }
  );

  test("shows a kept one's unsettled line, and none for a dispute its record only notes", async () => {
    const notes = ['dispute: too costly; brief: BRIEF-SILENT'];
    const {context} = await rerun([
      {...STANDING, notes, unsettled: 'no question was recorded'},
    ]);
    const {context: superseded} = await rerun([{...STANDING, notes}]);

    expect(comment(context)).toContain('Unsettled: no question was recorded.');
    expect(comment(superseded)).not.toContain('Unsettled:');
  });

  test("retries one its own fix's discarded test marks as security", async () => {
    const {context} = await rerun([
      {...STANDING, file: 'src/own.ts', outcome: 'open'},
    ]);

    context.state.findings = parkedStanding(context);

    const findings = withOwnDiscardedTest(context.state);

    expect(authoredOpenMinors(context, findings).map(({id}) => id)).toEqual([
      'review#2',
    ]);
  });

  test('keeps a recorded Major the PR review raises again as a Minor', async () => {
    const {context, fixed} = await rerun(
      [{...STANDING, file: 'src/own.ts', severity: 'Major'}],
      {
        prReview: [raisedAgain()],
      }
    );

    expect(fixed).toEqual([]);
    expect(context.state.findings).toMatchObject([
      {id: 'review#2', outcome: 'recorded', severity: 'Major'},
    ]);
  });

  test.each([
    ['a recorded Major', {severity: 'Major'}, {severity: 'Major'}],
    ['a recorded Major', {severity: 'Major'}, {severity: 'Critical'}],
    ['a recorded Minor', {}, {severity: 'Major'}],
    ['an open Minor', {outcome: 'open'}, {severity: 'Major'}],
  ] as const)(
    'fixes once %s the PR review raises again: %o, then %o',
    async (_name, prior, raise) => {
      const {context, fixed} = await raiseOver(prior, raise);

      expect(fixed).toEqual(['pr-review#1']);
      expect(context.state.findings.map(({id}) => id)).toEqual(['pr-review#1']);
      expect(context.state.leftovers).toEqual([]);
    }
  );

  test.each([
    ['Major', 'Major', 'Major'],
    ['Minor', 'Major', 'Major'],
    ['Critical', 'Major', 'Critical'],
  ] as const)(
    'keeps the one entry for a recorded %s raised again as a %s sibling in an unchanged file, as a %s',
    async (recorded, raised, kept) => {
      const {context, fixed} = await raiseOver(
        {severity: recorded},
        {isSibling: true, severity: raised}
      );

      expect(fixed).toEqual([]);
      expect(context.state.findings).toMatchObject([
        {id: 'review#2', isSibling: true, outcome: 'recorded', severity: kept},
      ]);
      expect(context.state.leftovers).toHaveLength(1);
    }
  );

  test('never folds a security raise of a recorded Major', async () => {
    const {context} = await raiseOver(
      {severity: 'Major'},
      {isFlaggedSecurity: true, isSecurity: true, severity: 'Major'}
    );

    expect(context.state.findings.map(({id}) => id)).toEqual([
      'review#2',
      'pr-review#1',
    ]);
  });

  test('gives a raise that replaces a declined one its fixer’s notes, as an earlier run’s', async () => {
    const raise = raisedAgain();

    await rerun(
      [
        {
          ...STANDING,
          file: 'src/own.ts',
          notes: ['cannot_fix: needs a schema change'],
        },
      ],
      {prReview: [raise]}
    );

    expect(raise.notes).toContain('cannot_fix: needs a schema change');
    expect(thisRunNotes(raise).some(isFixerNote)).toBe(false);
  });

  test('never says a raise’s earlier dispute recorded no question when its fix is abandoned', async () => {
    const {context} = await rerun(
      [
        {
          ...STANDING,
          file: 'src/own.ts',
          notes: ['dispute: too costly; brief: BRIEF-SILENT: may it be slow?'],
          question: 'may it be slow?',
        },
      ],
      {
        prReview: [raisedAgain()],
        runFix: async (_context, _label, targets) => {
          for (const target of targets) target.outcome = 'recorded';

          return NO_FIX;
        },
      }
    );

    expect(context.state.leftovers).toMatchObject([
      {summary: STANDING.summary},
    ]);
    expect(comment(context)).not.toContain(
      'no requirement question was recorded'
    );
  });

  test('keeps them for the next record when the rerun parks too', async () => {
    const {context} = await rerun([STANDING], {
      repairFinalGate: async () => {
        throw new Error('stopped');
      },
    });

    expect(recheckFindings(context.state.findings)).toMatchObject([
      {id: 'review#2', outcome: 'recorded'},
    ]);
  });
});

// A tracked Minor in `outcome`, and a Major raise of the same defect.
const pair = (
  outcome: Finding['outcome'],
  overrides: Partial<FlowContext> = {}
): {context: FlowContext; minor: Finding; raise: Finding} => {
  const context = flowContext(
    fakeEffects({onRun: () => ok('')}),
    async () => {
      throw new Error('no model call');
    },
    overrides
  );
  const minor: Finding = {...raisedAgain(), id: 'review#2', outcome};
  const raise: Finding = {...raisedAgain(), severity: 'Major'};

  context.state.findings.push(minor, raise);

  return {context, minor, raise};
};

describe('a Major raised over a Minor already tracked keeps both entries', () => {
  test('in the full loop, which holds the Minor as deferred', () => {
    const {context, minor, raise} = pair('deferred', {
      loop: {isAuthored: () => true, isUnacceptedAuthored: () => true},
    });

    dropReRaised(context, [raise], [minor]);

    expect(context.state.findings).toEqual([minor, raise]);
  });

  test('when a fix of this run already tried the Minor', () => {
    const {context, minor, raise} = pair('scope-exceeded');

    expect(foldTriedMinors(context, [raise])).toEqual([raise]);
    expect(context.state.findings).toEqual([minor, raise]);
  });
});
