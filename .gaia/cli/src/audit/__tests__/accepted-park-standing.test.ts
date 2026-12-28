/** What the rerun after a cut-short park's accepts does with the findings that park left standing. */
import {describe, expect, test} from 'vitest';
import {acceptKey} from '../accept.js';
import type {Acceptance} from '../accept.js';
import {renderComment} from '../comment.js';
import {isFixerNote, thisRunNotes} from '../finding-notes.js';
import type {FlowSteps} from '../flow-steps.js';
import {authoredOpenMinors} from '../minor-rubric.js';
import {parkedStanding, reportedLeftovers} from '../parked-minors.js';
import {dropReRaised, foldTriedMinors} from '../re-raised-minors.js';
import type {RecordFinding} from '../record.js';
import {recheckFindings} from '../review-scope.js';
import {addFindings} from '../review.js';
import {markRunSecurity, runSecuritySet} from '../run-security.js';
import type {Finding, FlowContext} from '../state.js';
import {
  NO_FIX,
  raisedAgain,
  raiseOver,
  rerun,
  STANDING,
} from './accepted-park-world.js';
import {summary} from './comment-fixtures.js';
import {fakeEffects, ok} from './fake-effects.js';
import {flowContext, withOwnDiscardedTest} from './fix-world.js';
import {HEAD} from './publish-world.js';

// A PR review that raises one finding through the run's own numbering.
const raising = (
  file: string,
  text: string,
  severity: Finding['severity'] = 'Minor'
): Partial<FlowSteps> => ({
  runPrReview: async (context) =>
    addFindings(context, 'pr-review', [{file, severity, summary: text}]),
});

const acceptOf = (finding: Partial<Acceptance['finding']>): Acceptance => ({
  finding: {
    file: 'src/a.ts',
    id: 'pr-review#1',
    isSecurity: true,
    number: 1,
    severity: 'Major',
    summary: 'accepted',
    ...finding,
  },
  head: HEAD,
  reason: 'by design',
});

const comment = ({state}: FlowContext): string =>
  renderComment(
    summary({
      findings: state.findings,
      leftovers: reportedLeftovers(state),
      verdict: 'clean',
    })
  );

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

    const [, left = ''] = comment(context).split('### Residuals');

    expect(left).toContain('a declined nit');
    expect(left).not.toContain('a recorded nit');
  });

  test('keeps the parked record’s other leftovers, less one this run raises itself, from before its first stage', async () => {
    const worthiness = {
      class: 'worthiness/fix',
      line: 0,
      path: '-',
      summary: 'renders: asserts nothing',
      test: {fullName: 'renders', signal: 's1'},
    };
    const held: unknown[] = [];
    const {context} = await rerun([], {
      leftovers: [worthiness],
      // An interrupt publishes what the state holds then.
      waitForCi: async ({state}) => {
        held.push(...reportedLeftovers(state));

        return {kind: 'green'};
      },
    });
    const {context: reRaised} = await rerun([], {
      leftovers: [worthiness],
      runWorthiness: async ({state}) => {
        state.leftovers.push({...worthiness});
      },
    });

    expect(held).toEqual([worthiness]);
    expect(reportedLeftovers(context.state)).toEqual([worthiness]);
    expect(reportedLeftovers(reRaised.state)).toEqual([worthiness]);
  });

  test('keeps a PR body finding, its id held, only until the PR review has read the description', async () => {
    const onBody: RecordFinding = {
      ...STANDING,
      file: 'PR body',
      id: 'pr-review#1',
      line: undefined,
      summary: 'a description nit',
    };
    const {context: read} = await rerun([onBody]);
    const {context: unread} = await rerun(
      [onBody],
      raising('src/b.ts', 'another nit')
    );

    expect(read.state.findings).toEqual([]);
    expect(
      unread.state.findings.map(({id, summary: text}) => [id, text])
    ).toEqual([
      ['pr-review#1', 'a description nit'],
      ['pr-review#2', 'another nit'],
    ]);
    expect(comment(unread)).toContain('a description nit');
  });

  test('numbers a new finding past every id the park’s record or an accept holds', async () => {
    const fixedBefore: RecordFinding = {
      ...STANDING,
      id: 'pr-review#1',
      outcome: 'fixed',
    };
    const {context: past} = await rerun(
      [fixedBefore],
      raising('src/b.ts', 'another nit')
    );
    const {context: pastAccept} = await rerun([fixedBefore], {
      ...raising('src/b.ts', 'another nit'),
      headAccepts: [acceptOf({id: 'pr-review#4'})],
    });
    const {context: pastEarlierAccept} = await rerun([fixedBefore], {
      ...raising('src/b.ts', 'another nit'),
      earlierAccepts: [
        {...acceptOf({id: 'pr-review#6'}), head: 'an-earlier-head'},
      ],
    });

    expect(past.state.findings.map(({id}) => id)).toEqual(['pr-review#2']);
    expect(pastAccept.state.findings.map(({id}) => id)).toEqual([
      'pr-review#5',
    ]);
    expect(pastEarlierAccept.state.findings.map(({id}) => id)).toEqual([
      'pr-review#7',
    ]);
  });

  // The record can hold a sibling or stale reference without the finding its
  // summary names, which an earlier head fixed.
  test.each([
    'the same defect as pr-review#3: a defect',
    'a reference the fix for pr-review#3 left stale',
  ])('numbers a new finding past the id a carried "%s" names', async (text) => {
    const {context} = await rerun(
      [
        {
          ...STANDING,
          file: 'src/g.ts',
          id: 'sibling#1',
          sibling: true,
          summary: text,
        },
      ],
      raising('src/b.ts', 'another nit')
    );

    expect(context.state.findings.map(({id}) => id)).toEqual([
      'sibling#1',
      'pr-review#4',
    ]);
  });

  test('parks on a Major raised again in the words of an accept that names no file', async () => {
    const accept = acceptOf({file: '', summary: 'a hole'});
    const {context} = await rerun([], {
      ...raising('', 'a hole', 'Major'),
      headAccepts: [accept],
      judgeFinding: async () => ({
        approach: '',
        asked: '',
        decision: 'park',
        evidence: '',
        reasoning: 'a real defect',
      }),
      runFix: async () => NO_FIX,
    });

    expect(context.state.findings).toMatchObject([
      {id: 'pr-review#2', outcome: 'open', severity: 'Major'},
    ]);
    expect(context.state.routeReason).toContain(
      'the judge parked a security finding (reasoning recorded locally)'
    );
  });

  test('an accept that names no file settles a raise that echoes its key', async () => {
    const accept = acceptOf({
      file: '',
      isScopeExceeded: true,
      isSecurity: false,
      summary: 'a hole',
    });
    const id = acceptKey(accept);
    const {context} = await rerun([], {
      headAccepts: [accept],
      runPrReview: async (flow) => {
        flow.state.everyAccept = [accept];

        return addFindings(flow, 'pr-review', [
          {file: '', id, severity: 'Major', summary: 'in other words'},
        ]);
      },
    });

    expect(context.state.findings).toMatchObject([
      {echoedAccept: 'a hole', id, outcome: 'scope-exceeded'},
    ]);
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

  test('keeps a recorded Minor and its security raise apart', async () => {
    const {context} = await raiseOver(
      {},
      {isFlaggedSecurity: true, isSecurity: true}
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

test('a Major raised over a Minor a fix of this run already tried keeps both entries', () => {
  const context = flowContext(fakeEffects({onRun: () => ok('')}), async () => {
    throw new Error('no model call');
  });
  const minor = {
    ...raisedAgain(),
    id: 'review#2',
    outcome: 'scope-exceeded',
  } as const;
  const raise: Finding = {...raisedAgain(), severity: 'Major'};

  context.state.findings.push(minor, raise);

  expect(foldTriedMinors(context, [raise])).toEqual([raise]);
  expect(context.state.findings).toEqual([minor, raise]);
});

const OTHER_SECURITY: Finding = {
  ...raisedAgain(),
  id: 'review#3',
  isFlaggedSecurity: true,
  isSecurity: true,
  line: 40,
};

test.each<[string, Partial<Finding>, Finding[], number]>([
  ['folded when only that test makes it security', {}, [], 0],
  ['kept when the reviewer flagged it', {isFlaggedSecurity: true}, [], 1],
  [
    'kept when another security finding covers its file',
    {},
    [OTHER_SECURITY],
    1,
  ],
])(
  'a tried Minor’s raise in the file of its own discarded test is %s',
  (_name, flag, others, kept) => {
    const context = flowContext(
      fakeEffects({onRun: () => ok('')}),
      async () => {
        throw new Error('no model call');
      }
    );
    const {state} = context;
    const raise = {...raisedAgain(), isFlaggedSecurity: false, ...flag};

    state.findings.push({
      ...raisedAgain(),
      id: 'review#2',
      isFlaggedSecurity: false,
      outcome: 'scope-exceeded',
    });
    withOwnDiscardedTest(state);

    state.findings.push(...others, raise);
    markRunSecurity(state.findings, runSecuritySet(state.findings));

    expect(raise.isSecurity).toBe(true);
    expect(foldTriedMinors(context, [raise])).toHaveLength(kept);
  }
);

test('the full loop never folds a raise its carried finding’s own discarded test makes security', () => {
  const context = flowContext(
    fakeEffects({onRun: () => ok('')}),
    async () => {
      throw new Error('no model call');
    },
    {loop: {isAuthored: () => true, isUnacceptedAuthored: () => true}}
  );
  const {state} = context;
  const carried = {
    ...raisedAgain(),
    id: 'review#2',
    isFlaggedSecurity: false,
  };
  const raise = {...raisedAgain(), isFlaggedSecurity: false};

  state.findings.push(carried);
  withOwnDiscardedTest(state);
  state.findings.push(raise);
  markRunSecurity(state.findings, runSecuritySet(state.findings));

  expect(dropReRaised(context, [raise], [carried])(raise)).toBe(true);
});
