/** A Minor on the pull request's own lines that no fix of the run lands. */
import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {settleCarriedLeftovers, settleLeftovers} from '../leftover-settle.js';
import {authoredOpenMinors} from '../minor-rubric.js';
import {leftStandingTag, REASON_TAGS} from '../reason-tags.js';
import {heldRunFindings} from '../review-scope.js';
import type {Finding, FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {treeWorld} from './fix-drop-world.js';
import type {ScriptedCall, World} from './fix-world.js';
import {
  commits,
  finding,
  fixer,
  flowContext,
  scriptedCalls,
  writer,
} from './fix-world.js';

const minorWith = (overrides: Partial<Finding> = {}): Finding =>
  finding({severity: 'Minor', ...overrides});

const authoredFix = (
  overrides: Partial<World>,
  steps: (
    world: World,
    effects: ReturnType<typeof treeWorld>['effects']
  ) => ScriptedCall[] = () => []
) => {
  const {effects, world} = treeWorld(overrides);
  const {call, specs} = scriptedCalls(steps(world, effects));
  const context = flowContext(effects, call, {
    isUnacceptedAuthored: () => true,
  });

  return {context, specs, world};
};

test.each([
  ["on the fix verifier's enforcement list", 'src/a.ts'],
  ['outside the repository', '/elsewhere/a.ts'],
])(
  'a Minor whose file is %s reaches no fixer and needs its own issue, in a later run too',
  async (_name, file) => {
    const {context, specs} = authoredFix({enforcementPaths: ['src/a.ts']});
    const minor = minorWith({file});

    context.state.findings.push(minor);
    await runFix(context, 'review', [minor]);

    expect(specs).toHaveLength(0);
    expect(minor.outcome).toBe('recorded');
    expect(leftStandingTag(minor, () => true)).toBe(REASON_TAGS.outOfScope);

    // A run that re-checks no code lists it from what this run's record keeps.
    const later = emptyAuditState();
    const notes = heldRunFindings(context.state.findings).flatMap(
      (entry) => entry.notes ?? []
    );

    settleCarriedLeftovers(later, [{...minor, notes}], {
      accepts: [],
      isAuthored: () => true,
    });

    expect(later.leftovers.map(({tag}) => tag)).toEqual([
      REASON_TAGS.outOfScope,
    ]);
  }
);

test('one whose fix was abandoned is left out of the next fix, except in the full loop', () => {
  const {context} = authoredFix({});
  const abandoned = minorWith({notes: ['fix 1 failed: the gate']});
  const declined = minorWith({notes: ['cannot_fix: too wide']});
  const loop = {isAuthored: () => true, isUnacceptedAuthored: () => true};

  expect(authoredOpenMinors(context, [abandoned, declined])).toEqual([
    declined,
  ]);
  expect(authoredOpenMinors({...context, loop}, [abandoned, declined])).toEqual(
    [abandoned, declined]
  );
});

/** What settling the run parks on, if anything. */
const parkReason = (context: FlowContext): string | undefined => {
  try {
    settleLeftovers(context);

    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
};

test.each([
  [
    'parks when its retry fails too',
    {
      isRetryProven: false,
      outcome: 'open',
      reason:
        'an abandoned fix discarded a failing security test (recorded locally)',
    },
  ],
  [
    'goes on when its retry passes a security test',
    {isRetryProven: true, outcome: 'fixed', reason: undefined},
  ],
])(
  "a Minors' fix abandoned with a failing security test is retried, and the run %s",
  async (_name, {isRetryProven, outcome, reason}) => {
    const {context, world} = authoredFix(
      {
        gate: {unit: isRetryProven ? [1, 1] : [1, 1, 1, 1]},
        securityRuns: isRetryProven ? [1, 1, 0] : [1, 1, 1, 1],
      },
      (theWorld, effects) => {
        const fix = fixer(theWorld, effects, {
          behaviors: [{behavior: 'only owners read', kind: 'access'}],
        });
        const written = writer(theWorld, effects, {
          file: 'apps/web/app/routes/x.test.ts',
          status: 'written',
        });
        // The test stays red after one code fix, then the gate after its own.
        const abandoned = [fix, written, fix, fix];

        effects.files.set('/tree/apps/web/package.json', '{}');

        return [...abandoned, ...(isRetryProven ? [fix, written] : abandoned)];
      }
    );
    const minor = minorWith();

    context.state.findings.push(minor);
    await runFix(context, 'review', [minor]);

    expect(commits(world)).toHaveLength(0);

    const retried = authoredOpenMinors(context, context.state.findings);

    expect(retried).toEqual([minor]);
    await runFix(context, 'retry', retried);

    expect(world.securityRuns).toEqual([]);
    expect(minor.outcome).toBe(outcome);

    expect(parkReason(context)).toBe(reason);
  }
);

describe("a Minor that shares its file with its abandoned fix's discarded test", () => {
  const file = 'apps/web/app/routes/x.test.ts';

  test.each<[string, Partial<Finding>, Finding[], boolean]>([
    ['is retried', {}, [], true],
    [
      'stays out when its reviewer flagged it as security',
      {isFlaggedSecurity: true},
      [],
      false,
    ],
    [
      'stays out when another security finding is in the file',
      {},
      [finding({file, id: 'review#9', isSecurity: true})],
      false,
    ],
  ])('%s', (_name, overrides, others, isRetried) => {
    const {context} = authoredFix({});
    const minor = minorWith({
      file,
      isSecurity: true,
      notes: ['fix 1 failed: the gate'],
      ...overrides,
    });

    // `isFlaggedSecurity` is false on every review finding with no own flag.
    minor.isFlaggedSecurity ??= false;
    context.state.findings.push(
      minor,
      finding({
        discardedTestTargets: [minor.id],
        file,
        id: 'security-test-1#1',
        isSecurity: true,
        outcome: 'recorded',
      }),
      ...others
    );

    expect(authoredOpenMinors(context, context.state.findings)).toEqual(
      isRetried ? [minor] : []
    );
  });
});
