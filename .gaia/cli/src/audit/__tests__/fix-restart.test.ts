import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {runFix} from '../fix.js';
import {
  commits,
  finding,
  fixer,
  flowContext,
  idle,
  MACHINERY,
  newWorld,
  scriptedCalls,
  sessionless,
  worldEffects,
} from './fix-world.js';

const resets = (effectsRuns: {args: readonly string[]}[]): number =>
  effectsRuns.filter((call) => call.args.includes('--hard')).length;

describe('runFix', () => {
  test('an idle fixer gets one continuation in its own session', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([idle, fixer(world, effects)]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(outcome.isCommitted).toBe(true);
    expect(specs[1]?.resume).toBe('fixer-session');
    expect(specs[1]?.prompt).toContain('You changed no file');
  });

  test.each([
    {changed: [], tree: 'untouched'},
    {changed: ['src/a.ts'], tree: 'partly edited'},
  ])(
    'a first call that started no session gets the fixer prompt again, tree $tree, and keeps the verifier retry',
    async ({changed}) => {
      const world = newWorld({verdicts: [['undeclared-path: x'], []]});
      const effects = worldEffects(world);

      const failed = sessionless(
        () => {
          world.changed.push(...changed);

          return undefined;
        },
        {isOk: false}
      );
      const {call, specs} = scriptedCalls([
        failed,
        fixer(world, effects),
        fixer(world, effects),
      ]);
      const outcome = await runFix(flowContext(effects, call), 'round-1', [
        finding(),
      ]);

      expect(specs[1]?.resume).toBeUndefined();
      expect(specs[1]?.prompt).toContain(specs[0]?.prompt);
      expect(specs[1]?.prompt).toContain('No earlier call returned a session');
      expect(specs[1]?.label).toBe('Fix (second pass, restart)');
      expect(specs[1]?.prompt).not.toContain('You changed no file');
      expect(specs[1]?.prompt).not.toContain('The verifier refused');
      expect(specs[2]?.resume).toBe('fixer-session');
      expect(specs[2]?.prompt).toContain('undeclared-path: x');
      expect(outcome.isCommitted).toBe(true);
    }
  );

  test('a successful call with no session is not restarted, and its later continuation carries the fixer prompt', async () => {
    const world = newWorld({verdicts: [['undeclared-path: x'], []]});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      sessionless(fixer(world, effects)),
      fixer(world, effects),
    ]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(specs).toHaveLength(2);
    expect(specs[1]?.resume).toBeUndefined();
    expect(specs[1]?.prompt).toContain(specs[0]?.prompt);
    expect(specs[1]?.prompt).toContain('undeclared-path: x');
    expect(outcome.isCommitted).toBe(true);
  });

  test('a merge base with no restart note restarts with the fixer prompt', async () => {
    const world = newWorld();
    const effects = worldEffects(world);

    effects.files.delete(`${MACHINERY}/.gaia/audit/prompts/fixer-restart.md`);
    const {call, specs} = scriptedCalls([
      sessionless(idle, {isOk: false}),
      fixer(world, effects),
    ]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(specs[1]?.prompt).toContain(specs[0]?.prompt);
    expect(specs[1]?.prompt).toContain(
      'declare in your result every path an earlier call changed'
    );
    expect(specs[1]?.prompt).toContain('security test files: none');
    expect(outcome.isCommitted).toBe(true);
  });

  test('an idle first call with no session restarts without the idle follow-up', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      sessionless(idle),
      fixer(world, effects),
    ]);

    await runFix(flowContext(effects, call), 'round-1', [finding()]);

    expect(specs[1]?.prompt).toContain(specs[0]?.prompt);
    expect(specs[1]?.prompt).not.toContain('You changed no file');
  });

  test.each([{isOk: false}, {isOk: true}])(
    'a restart that also starts no session abandons the fix (isOk: $isOk)',
    async ({isOk}) => {
      const world = newWorld();
      const effects = worldEffects(world);
      const unnamed = sessionless(idle, {isOk});
      const {call, specs} = scriptedCalls([unnamed, unnamed]);
      const context = flowContext(effects, call);
      const outcome = await runFix(context, 'round-1', [finding()]);

      expect(specs).toHaveLength(2);
      expect(outcome.isCommitted).toBe(false);
      expect(resets(effects.runs)).toBe(1);
      expect(context.state.fixes[0]?.outcome).toContain(
        'the fixer started no session'
      );
    }
  );

  test('a rate-limited fixer stops the audit as interrupted and resets the tree', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([() => ({isOk: false, isRateLimited: true})]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', [finding()])
    ).rejects.toEqual(
      new AuditStop('interrupted', 'fixer-1-1 hit a rate limit')
    );
    expect(resets(effects.runs)).toBe(1);
  });

  test('a verifier refusal gets one continuation and records a lost test', async () => {
    const world = newWorld({verdicts: [['test-deleted: src/a.test.ts'], []]});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(outcome.isCommitted).toBe(true);
    expect(specs[1]?.prompt).toContain('test-deleted: src/a.test.ts');
    expect(context.state.tests).toEqual([
      'A fix attempt in round 1 was refused: it deleted a test.',
    ]);
  });

  test('a test lost on both attempts is noted once, then the round is abandoned', async () => {
    const world = newWorld({
      verdicts: [
        ['test-deleted: src/a.test.ts'],
        ['test-deleted: src/a.test.ts'],
      ],
    });
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding()]);

    expect(context.state.tests).toEqual([
      'A fix attempt in round 1 was refused: it deleted a test.',
      'Fix round 1 was abandoned (the fix verifier refused it); none of its fixes was committed.',
    ]);
  });

  test('a second verifier refusal abandons the fix and resets the tree', async () => {
    const world = newWorld({
      verdicts: [['undeclared-path: x'], ['undeclared-path: x']],
    });
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const target = finding();
    const outcome = await runFix(context, 'round-1', [target]);

    expect(outcome.isCommitted).toBe(false);
    expect(target.outcome).toBe('open');
    expect(resets(effects.runs)).toBe(1);
    expect(commits(world)).toHaveLength(0);
    expect(context.state.fixes[0]?.outcome).toBe(
      'not committed: the fix verifier refused it'
    );
  });

  test('a git add that refuses abandons the fix', async () => {
    const world = newWorld({addExit: 128});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([fixer(world, effects)]);
    const context = flowContext(effects, call);
    const target = finding();
    const outcome = await runFix(context, 'round-1', [target]);

    expect(outcome.isCommitted).toBe(false);
    expect(resets(effects.runs)).toBe(1);
    expect(context.state.fixes[0]?.outcome).toMatch(/git add refused/);
  });

  test('a commit a hook refuses abandons the fix', async () => {
    const world = newWorld({commitExit: 1});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([fixer(world, effects)]);
    const context = flowContext(effects, call);
    const target = finding();
    const outcome = await runFix(context, 'round-1', [target]);

    expect(outcome.isCommitted).toBe(false);
    expect(target.outcome).toBe('open');
    expect(resets(effects.runs)).toBe(1);
    expect(context.state.fixes[0]?.outcome).toMatch(/commit refused/);
  });
});
