/** A judge's direction past a limit on the fixer's edits, through the check and the fix it is left to. */
import {describe, expect, test} from 'vitest';
import {checkDirection} from '../direction-check.js';
import {runFix} from '../fix.js';
import {fixAndHold} from '../run-repair.js';
import type {Finding} from '../state.js';
import {directed} from './direction-fixtures.js';
import {
  finding,
  fixer,
  flowContext,
  idle,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const isAuthored = (): boolean => true;

const OVER_BUDGET = {
  answer: 'over-budget',
  barred: 'src/caller.ts',
  requirement: '',
  requirement_id: '',
  step: 'also edit its caller in src/caller.ts',
};
const ENFORCEMENT = {
  ...OVER_BUDGET,
  answer: 'infeasible',
  barred: '.claude/hooks/guard.sh',
  step: 'also edit the guard',
};

// The check's answer, then a fixer that refuses the entry for `reason`.
const fixRefusing = async (
  target: Finding,
  check: Record<string, string>,
  reason: string,
  others: readonly Finding[] = []
): Promise<string[]> => {
  const world = newWorld();
  const effects = worldEffects(world);
  const {call, specs} = scriptedCalls([
    () => ({structured: check}),
    fixer(world, effects, {
      changes: [],
      entries: [{disposition: 'cannot_fix', reason}],
    }),
    idle,
  ]);
  const context = flowContext(effects, call, {
    loop: {isAuthored, isUnacceptedAuthored: isAuthored},
  });

  context.state.findings.push(target, ...others);

  await fixAndHold(
    {context, heldOut: [], steps: {checkDirection, runFix}},
    'judge-redirect',
    [target]
  );

  return specs.map(({kind}) => kind);
};

describe('a direction that needs an edit the fixer may not make', () => {
  test.each([
    [
      'past its scope budget',
      OVER_BUDGET,
      'scope: src/caller.ts must change too',
      'scope-exceeded',
    ],
    [
      'on an enforcement path',
      ENFORCEMENT,
      'the repair edits .claude/hooks/guard.sh',
      'recorded',
    ],
  ])(
    'a Minor whose direction is %s goes to its fixer, not parked by the check',
    async (_name, check, reason, outcome) => {
      const target = directed({severity: 'Minor'});

      await expect(fixRefusing(target, check, reason)).resolves.toContain(
        'fixer'
      );
      expect(target.outcome).toBe(outcome);
    }
  );

  test('a Major whose direction is past its scope budget parks with the finding to accept', async () => {
    const target = directed();

    await expect(
      fixRefusing(target, OVER_BUDGET, 'scope: src/caller.ts must change too')
    ).rejects.toMatchObject({stopping: [target], verdict: 'parked'});
    expect(target.outcome).toBe('scope-exceeded');
  });

  test.each(['Major', 'Critical'] as const)(
    'a %s whose direction is on an enforcement path parks before its fix, with the finding to accept',
    async (severity) => {
      const target = directed({severity});

      await expect(
        fixRefusing(target, ENFORCEMENT, 'no fixer may run')
      ).rejects.toMatchObject({
        message: expect.stringContaining('.claude/hooks/guard.sh') as string,
        stopping: [target],
      });
      expect(target.outcome).toBe('open');
      expect(target.notes).toEqual([]);
    }
  );

  test.each([
    ['discarded', {discardedTestTargets: ['review#2'], outcome: 'recorded'}],
    ['held out', {outcome: 'open'}],
  ] as const)(
    "a Major parked on its direction is offered, as on the judge's park, while a security test stands %s",
    async (_name, {outcome, ...marks}) => {
      const target = directed();
      const standing = finding({
        discardedTestTargets:
          'discardedTestTargets' in marks ?
            [...marks.discardedTestTargets]
          : undefined,
        id: 'security-test-1#1',
        isSecurity: true,
        outcome,
        source: 'security-test-1',
      });

      await expect(
        fixRefusing(target, ENFORCEMENT, 'no fixer may run', [standing])
      ).rejects.toMatchObject({stopping: [target], verdict: 'parked'});
    }
  );

  test('a conflict redirect parked on its direction offers no accept while a security test stands', async () => {
    const standing = finding({
      id: 'security-test-1#1',
      isSecurity: true,
      outcome: 'open',
      source: 'security-test-1',
    });

    await expect(
      fixRefusing(
        directed({isJudgeRedirected: true}),
        ENFORCEMENT,
        'no fixer may run',
        [standing]
      )
    ).rejects.toMatchObject({stopping: [], verdict: 'parked'});
  });

  test.each([
    ['discarded', {discardedTestTargets: ['review#2'], outcome: 'recorded'}],
    ['held out', {outcome: 'open'}],
  ] as const)(
    'a conflict redirect parked on its direction offers no accept while a security test stands %s',
    async (_name, {outcome, ...marks}) => {
      const target = directed({isJudgeRedirected: true});
      const standing = finding({
        discardedTestTargets:
          'discardedTestTargets' in marks ?
            [...marks.discardedTestTargets]
          : undefined,
        id: 'security-test-1#1',
        isSecurity: true,
        outcome,
        source: 'security-test-1',
      });

      await expect(
        fixRefusing(target, ENFORCEMENT, 'no fixer may run', [standing])
      ).rejects.toMatchObject({stopping: [], verdict: 'parked'});
      expect(target.outcome).toBe('open');
      expect(standing.outcome).toBe(outcome);
    }
  );
});
