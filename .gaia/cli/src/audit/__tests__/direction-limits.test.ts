/** A judge's direction past a limit on the fixer's edits, through the check and the fix it is left to. */
import {describe, expect, test} from 'vitest';
import {settleAcceptedConflicts} from '../accept-settle.js';
import {
  acceptedPark,
  numberStopping,
  readAccepts,
  writeStopping,
} from '../accept.js';
import {checkDirection} from '../direction-check.js';
import {runFix} from '../fix.js';
import type {FlowSteps} from '../flow-steps.js';
import {settleConflicts} from '../judge.js';
import type {JudgeRuling} from '../judge.js';
import {acceptableStopping} from '../leftover-settle.js';
import {AuditStop} from '../model.js';
import {fixAndHold, judgeStanding} from '../run-repair.js';
import type {Finding, FlowContext} from '../state.js';
import {directed} from './direction-fixtures.js';
import {fakeEffects} from './fake-effects.js';
import {
  finding,
  fixer,
  flowContext,
  idle,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import {acceptContext, acceptStopping, BASE} from './park-accept-world.js';
import {HEAD} from './publish-world.js';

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

const REDIRECT: JudgeRuling = {
  approach: 'also edit the guard',
  asked: 'redirect',
  decision: 'redirect',
  evidence: '',
  reasoning: '',
};

// A fix the enforcement path parks before its fixer, after `prepare`.
const parkOnEnforcement = async (
  target: Finding,
  others: readonly Finding[],
  prepare?: (context: FlowContext) => Promise<void>
): Promise<{context: FlowContext; stop: AuditStop}> => {
  const {call} = scriptedCalls([() => ({structured: ENFORCEMENT})]);
  const context = flowContext(worldEffects(newWorld()), call);

  context.state.findings.push(target, ...others);
  await prepare?.(context);

  const stop: unknown = await fixAndHold(
    {context, heldOut: [], steps: {checkDirection, runFix}},
    'judge-redirect',
    [target]
  ).catch((error: unknown) => error);

  if (!(stop instanceof AuditStop)) throw new Error('the run did not park');

  return {context, stop};
};

const offeredAt = (context: FlowContext, stop: AuditStop): readonly Finding[] =>
  acceptableStopping(stop.stopping, context.state.findings, context.state);

const judgeRedirecting = async (): Promise<JudgeRuling> => REDIRECT;

const conflicted = (): Finding =>
  finding({
    challenger: 'requirement-conflict',
    summary: 'both repairs break a requirement',
  });

const critical = (): Finding =>
  finding({
    file: 'src/b.ts',
    id: 'review#2',
    isSecurity: true,
    severity: 'Critical',
    summary: 'the token is logged in plain text',
  });

const redirectedPark = async (
  beside: Finding = critical()
): Promise<
  Awaited<ReturnType<typeof parkOnEnforcement>> & {target: Finding}
> => {
  const target = conflicted();
  const park = await parkOnEnforcement(target, [beside], async (context) => {
    await settleConflicts(context, [target], {judge: judgeRedirecting});
  });

  return {...park, target};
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

  test.each([
    ['discarded', {discardedTestTargets: ['review#2'], outcome: 'recorded'}],
    ['held out', {outcome: 'open'}],
  ] as const)(
    'a conflict redirect parked on its direction offers only itself while a security test stands %s',
    async (_name, {outcome, ...marks}) => {
      const target = directed({
        isConflictDirection: true,
        isJudgeRedirected: true,
      });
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

      const {context, stop} = await parkOnEnforcement(target, [standing]);

      expect(stop).toMatchObject({stopping: [target], verdict: 'parked'});
      expect(context.state.isConflictPark).toBe(true);
      expect(offeredAt(context, stop)).toEqual([target]);
      expect(target.outcome).toBe('open');
      expect(standing.outcome).toBe(outcome);
    }
  );

  test('a redirect at the cap of a once conflict-redirected finding parks as an ordinary one', async () => {
    const target = finding({isJudgeRedirected: true});
    const {call} = scriptedCalls([() => ({structured: ENFORCEMENT})]);
    const context = flowContext(worldEffects(newWorld()), call);

    context.state.findings.push(
      target,
      finding({
        id: 'security-test-1#1',
        isSecurity: true,
        severity: 'Minor',
        source: 'security-test-1',
      })
    );

    await expect(
      judgeStanding(
        {
          context,
          heldOut: [],
          steps: {
            checkDirection,
            judgeFinding: judgeRedirecting,
            runFix,
          } as unknown as FlowSteps,
        },
        'the cap',
        'round'
      )
    ).rejects.toMatchObject({stopping: [target], verdict: 'parked'});
    expect(context.state.isConflictPark).toBeUndefined();
  });
});

describe('a conflict redirect onto an enforcement path, beside a security Critical', () => {
  test('offers only the Major, as a conflict park', async () => {
    const {context, stop, target} = await redirectedPark();

    expect(offeredAt(context, stop)).toEqual([target]);
    expect(context.state.isConflictPark).toBe(true);
  });

  test('reruns the whole flow on its accept, which settles only the Major', async () => {
    const {context, stop} = await redirectedPark();
    const effects = fakeEffects();
    const numbered = numberStopping(offeredAt(context, stop));

    writeStopping(
      acceptContext(effects),
      {
        base: BASE,
        head: HEAD,
        isConflictPark: context.state.isConflictPark,
        isEveryStageRun: false,
      },
      numbered
    );
    acceptStopping(effects, HEAD, numbered);

    expect(acceptedPark(acceptContext(effects), HEAD)).toBeUndefined();

    const rerun = [conflicted(), critical()];

    settleAcceptedConflicts(readAccepts(acceptContext(effects), HEAD), rerun);

    expect(rerun.map(({outcome}) => outcome)).toEqual(['recorded', 'open']);
  });
});

describe('a conflict redirect onto an enforcement path, beside a security finding', () => {
  test.each([
    ['a security Critical', critical],
    [
      'a held-out security test',
      (): Finding => ({
        ...critical(),
        id: 'security-test-1#1',
        source: 'security-test-1',
      }),
    ],
    [
      'a discarded security test',
      (): Finding => ({
        ...critical(),
        discardedTestTargets: ['review#2'],
        id: 'security-test-1#1',
        outcome: 'recorded',
        source: 'security-test-1',
      }),
    ],
  ])(
    'offers only the conflict, whose accept reruns the flow and settles it alone, beside %s',
    async (_name, beside) => {
      const {context, stop, target} = await redirectedPark(beside());
      const offered = offeredAt(context, stop);

      expect(offered).toEqual([target]);

      const effects = fakeEffects();
      const numbered = numberStopping(offered);

      writeStopping(
        acceptContext(effects),
        {
          base: BASE,
          head: HEAD,
          isConflictPark: context.state.isConflictPark,
          isEveryStageRun: false,
        },
        numbered
      );
      acceptStopping(effects, HEAD, numbered);

      // Nothing is cleared by the accept alone, so the whole flow runs again.
      expect(acceptedPark(acceptContext(effects), HEAD)).toBeUndefined();

      const rerun = [conflicted(), beside()];

      settleAcceptedConflicts(readAccepts(acceptContext(effects), HEAD), rerun);

      expect(rerun[0]?.outcome).toBe('recorded');
      expect(rerun[1]).toEqual(beside());
    }
  );
});
