/** What the rerun after a cut-short park's accepts does with the findings that park left standing. */
import {describe, expect, test} from 'vitest';
import {renderComment} from '../comment.js';
import {thisRunNotes} from '../finding-notes.js';
import type {FlowSteps} from '../flow-steps.js';
import {authoredOpenMinors} from '../minor-rubric.js';
import {parkedStanding} from '../parked-minors.js';
import {dropChallenged, foldTriedMinors} from '../re-raised-minors.js';
import type {RecordFinding} from '../record.js';
import {recheckFindings} from '../review-scope.js';
import {addFindings} from '../review.js';
import type {Finding, FlowContext} from '../state.js';
import {isFixerNote} from '../state.js';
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

  test('holds the parked record’s other leftovers while CI runs, so an interrupt there keeps them', async () => {
    const worthiness = {
      class: 'worthiness/fix',
      line: 0,
      path: '-',
      summary: 'a worthiness leftover',
    };
    const held: unknown[] = [];

    await rerun([], {
      leftovers: [worthiness],
      waitForCi: async ({state}) => {
        held.push(...state.leftovers);

        return {kind: 'green'};
      },
    });

    expect(held).toEqual([worthiness]);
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

    dropChallenged(context, [raise], [minor]);

    expect(context.state.findings).toEqual([minor, raise]);
  });

  test('when a fix of this run already tried the Minor', () => {
    const {context, minor, raise} = pair('scope-exceeded');

    expect(foldTriedMinors(context, [raise])).toEqual([raise]);
    expect(context.state.findings).toEqual([minor, raise]);
  });
});
