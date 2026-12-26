import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import {repairFinalGate} from '../fix-final-gate.js';
import {runFix} from '../fix.js';
import {ok} from './fake-effects.js';
import {
  AUDIT,
  finding,
  fixer,
  flowContext,
  idle,
  newWorld,
  ranGateSteps,
  scriptedCalls,
  worldEffects,
  writer,
} from './fix-world.js';

describe('the fix-tier gate', () => {
  test('a failing step gets one fixer repair', async () => {
    const world = newWorld({gate: {unit: [1]}});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(specs[1]?.prompt).toContain('failed at its unit step');
    expect(outcome.isCommitted).toBe(true);
  });

  test('the same step failing after its repair abandons the fix', async () => {
    const world = newWorld({gate: {unit: [1, 1]}});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const target = finding({severity: 'Critical'});
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      target,
    ]);

    expect(outcome.isCommitted).toBe(false);
    expect(target.outcome).toBe('open');
  });

  test('a fix gets at most two repairs across steps', async () => {
    const world = newWorld({gate: {lint: [1], typecheck: [1], unit: [1]}});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(specs).toHaveLength(3);
    expect(outcome.isCommitted).toBe(false);
    expect(context.state.fixes[0]?.outcome).toBe(
      'not committed: gate failed at unit'
    );
  });

  test('the release manifest repair does not count against the two', async () => {
    const world = newWorld({gate: {lint: [1], unit: [1]}});
    const effects = worldEffects(world);
    const {runAsync} = effects;
    // The round-open check, then the first gate run; later runs are clean.
    const manifestExits = [0, 1];

    effects.runAsync = async (command, args, options) =>
      args.includes('--check') ?
        {exitCode: manifestExits.shift() ?? 0, stderr: '', stdout: ''}
      : runAsync(command, args, options);
    const {call, specs} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call, {isMaintainerRepo: true});
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(specs[2]?.prompt).toContain('failed at its release-manifest step');
    expect(specs).toHaveLength(4);
    expect(outcome.isCommitted).toBe(true);
  });

  test("a release manifest failure naming a writer's test goes to the fixer", async () => {
    const testFile = 'apps/web/app/routes/x.test.ts';
    const world = newWorld();
    const effects = worldEffects(world);
    const {runAsync} = effects;
    // The round-open check, then the first gate run; later runs are clean.
    const report = {
      exitCode: 1,
      stderr: '',
      stdout: `{"drift":[],"extra":[],"missing":[{"file":"${testFile}"}],"regionDrift":[]}`,
    };
    const manifestChecks = [ok(), report];

    effects.runAsync = async (command, args, options) =>
      args.includes('--check') ?
        (manifestChecks.shift() ?? ok())
      : runAsync(command, args, options);
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [{behavior: 'only owners read', kind: 'access'}],
      }),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
    ]);
    const outcome = await runFix(
      flowContext(effects, call, {isMaintainerRepo: true}),
      'round-1',
      [finding()]
    );

    expect(specs[2]?.prompt).toContain('failed at its release-manifest step');
    expect(specs[2]?.prompt).not.toContain('a test you wrote');
    expect(outcome.isCommitted).toBe(true);
  });

  test.each([
    ['earns one more after another step is repaired', [0, 1, 0, 1], 3, true],
    ['is not repaired twice in a row', [0, 1, 1], 1, false],
  ])(
    'the release manifest step %s',
    async (_name, exits, repairs, isCommitted) => {
      const world = newWorld({gate: {typecheck: [1]}});
      const effects = worldEffects(world);
      const {runAsync} = effects;
      const manifestExits = [...exits];

      effects.runAsync = async (command, args, options) =>
        args.includes('--check') ?
          {exitCode: manifestExits.shift() ?? 0, stderr: '', stdout: ''}
        : runAsync(command, args, options);
      const {call, specs} = scriptedCalls(
        Array.from({length: repairs + 1}, () => fixer(world, effects))
      );
      const outcome = await runFix(
        flowContext(effects, call, {isMaintainerRepo: true}),
        'round-1',
        [finding()]
      );

      expect(specs).toHaveLength(repairs + 1);
      expect(outcome.isCommitted).toBe(isCommitted);
    }
  );

  test("a failure naming a writer's test goes back to that writer", async () => {
    const testFile = 'apps/web/app/routes/x.test.ts';
    const world = newWorld({
      gate: {lint: [1]},
      gateOutput: {lint: `${testFile}: unused variable`},
    });
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [{behavior: 'only owners read', kind: 'access'}],
      }),
      writer(world, effects, {file: testFile, status: 'written'}),
      idle,
    ]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(specs[2]).toMatchObject({
      agent: 'security-test-writer',
      resume: 'security-writer-session',
    });
    expect(specs[2]?.prompt).toContain(
      `failed at its lint step on ${testFile}`
    );
    expect(outcome.isCommitted).toBe(true);
  });
});

describe('repairFinalGate', () => {
  test('a passing final tier commits nothing', async () => {
    const world = newWorld();
    const {call, specs} = scriptedCalls([]);
    const outcome = await repairFinalGate(
      flowContext(worldEffects(world), call)
    );

    expect(outcome.isCommitted).toBe(false);
    expect(specs).toHaveLength(0);
    expect(ranGateSteps(world)).toEqual(['e2e', 'dev-smoke', 'build']);
  });

  test('a failing step is repaired through a committed fix', async () => {
    const world = newWorld({gate: {build: [1]}});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([fixer(world, effects, {entries: []})]);
    const context = flowContext(effects, call);
    const outcome = await repairFinalGate(context);

    expect(outcome).toMatchObject({after: 'head-2', isCommitted: true});
    expect(specs[0]?.prompt).toContain('dispositions.json');
    expect(context.state.findings[0]).toMatchObject({
      outcome: 'fixed',
      source: 'final-gate',
    });
  });

  test('a refused step parks with no repair', async () => {
    // Read from the wrapper, so its refusal code and the gate's cannot drift.
    const wrapper = readFileSync(
      new URL(
        '../../../../../apps/web/.playwright/storybook-run.ts',
        import.meta.url
      ),
      'utf8'
    );
    const refusedExitCode = Number(
      /const REFUSED_EXIT_CODE = (\d+);/.exec(wrapper)?.[1]
    );
    const world = newWorld({gate: {e2e: [refusedExitCode]}});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([]);

    await expect(
      repairFinalGate(flowContext(effects, call))
    ).rejects.toMatchObject({
      isUnfinishedOnly: true,
      message: expect.stringContaining('final gate: e2e was refused'),
      verdict: 'parked',
    });
    expect(specs).toHaveLength(0);
    expect(effects.files.get(`${AUDIT}/events.jsonl`)).toMatch(
      /"failed":"e2e".*"kind":"gate"|"kind":"gate".*"failed":"e2e"/
    );
  });

  test('a step still failing after its repair parks', async () => {
    const world = newWorld({gate: {e2e: [1, 1]}});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([fixer(world, effects, {entries: []})]);

    await expect(
      repairFinalGate(flowContext(effects, call))
    ).rejects.toMatchObject({
      isUnfinishedOnly: false,
      message: 'final gate: e2e',
      verdict: 'parked',
    });
  });
});
