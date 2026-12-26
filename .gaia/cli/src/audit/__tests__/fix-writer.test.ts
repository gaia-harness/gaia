import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {
  commits,
  finding,
  fixer,
  flowContext,
  idle,
  newWorld,
  ranGateSteps,
  scriptedCalls,
  sessionless,
  worldEffects,
  writer,
} from './fix-world.js';

const behaviors = [{behavior: 'only owners read', kind: 'access'}];
const testFile = 'apps/web/app/routes/x.test.ts';
const restartNote = 'No earlier call returned a session';

describe('a security writer with no session to continue', () => {
  test('a failed first call is restarted with its task before the edit check', async () => {
    const world = newWorld();
    const effects = worldEffects(world);

    effects.files.set('/tree/apps/web/package.json', '{}');
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      sessionless(() => undefined, {isOk: false}),
      writer(world, effects, {file: testFile, status: 'written'}),
    ]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(specs[2]).toMatchObject({
      label: 'Security tests 1 (restart)',
      resume: undefined,
    });
    expect(specs[2]?.prompt).toContain(specs[1]?.prompt);
    expect(specs[2]?.prompt).toContain(restartNote);
    expect(specs).toHaveLength(3);
    expect(outcome.isCommitted).toBe(true);
  });

  test("a refused edit's retry carries the task when the first call started no session", async () => {
    const world = newWorld({writerChecks: [1, 0]});
    const effects = worldEffects(world);

    effects.files.set('/tree/apps/web/package.json', '{}');
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      sessionless(writer(world, effects, {file: testFile, status: 'written'})),
      writer(world, effects, {file: testFile, status: 'written'}),
    ]);

    await runFix(flowContext(effects, call), 'round-1', [finding()]);

    expect(specs[2]?.resume).toBeUndefined();
    expect(specs[2]?.prompt).toContain(specs[1]?.prompt);
    expect(specs[2]?.prompt).toContain(restartNote);
    expect(specs[2]?.prompt).toContain('The verifier refused your edit');
  });

  test('a restart that also starts no session abandons the fix', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const unnamed = sessionless(() => undefined, {isOk: false});
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      unnamed,
      unnamed,
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(specs).toHaveLength(3);
    expect(outcome.isCommitted).toBe(false);
    expect(context.state.fixes[0]?.outcome).toContain(
      'the security test writer started no session'
    );
  });

  test('a resumed writer whose second try named no session goes on with its own', async () => {
    const world = newWorld({writerChecks: [1, 0]});
    const effects = worldEffects(world);
    const unnamed = sessionless(
      writer(world, effects, {file: testFile, status: 'written'})
    );

    effects.files.set('/tree/apps/web/package.json', '{}');
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
      (spec) => ({...unnamed(spec), isRetried: true}),
    ]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(specs[2]?.resume).toBeDefined();
    expect(outcome.isCommitted).toBe(true);
  });

  test('a writer that ran out of time twice abandons the fix, with no restart', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      () => ({isOk: false, isRetried: true, isTimedOut: true}),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(specs).toHaveLength(2);
    expect(outcome.isCommitted).toBe(false);
    expect(context.state.fixes[0]?.outcome).toContain(
      'the security test writer ran out of time'
    );
  });

  test('a writer whose command may still be running parks the run', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      () => ({hasSurvivors: true, isOk: false, isTimedOut: true}),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', [finding()])
    ).rejects.toMatchObject({isUnfinishedOnly: true, verdict: 'parked'});
    expect(specs).toHaveLength(2);
    expect(commits(world)).toEqual([]);
    expect(ranGateSteps(world)).toEqual([]);
  });

  test("a gate repair of the writer's test carries the task when the writer has no session", async () => {
    const world = newWorld({
      gate: {lint: [1]},
      gateOutput: {lint: `${testFile}: unused variable`},
    });
    const effects = worldEffects(world);

    effects.files.set('/tree/apps/web/package.json', '{}');
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      sessionless(writer(world, effects, {file: testFile, status: 'written'})),
      idle,
    ]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(specs[2]).toMatchObject({
      agent: 'security-test-writer',
      resume: undefined,
    });
    expect(specs[2]?.prompt).toContain(specs[1]?.prompt);
    expect(specs[2]?.prompt).toContain(
      `failed at its lint step on ${testFile}`
    );
    expect(outcome.isCommitted).toBe(true);
  });
});
