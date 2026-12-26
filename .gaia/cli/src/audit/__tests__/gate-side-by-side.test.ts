/** The fix tier's steps that run at the same time. */
import {expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {runGate} from '../gate.js';
import {newSuiteState} from '../suite.js';
import {deferred} from './deferred.js';
import {argvOf} from './fake-effects.js';
import {
  AUDIT,
  finding,
  fixer,
  flowContext,
  newWorld,
  ranGateSteps,
  scriptedCalls,
  worldEffects,
  writer,
} from './fix-world.js';
import type {World} from './fix-world.js';
import {gateIn} from './gate-world.js';

const maintainerGate = (gate: World['gate'] = {}) =>
  gateIn(['src/a.ts'], {gate, isMaintainerRepo: true});

test("a writer's test named only by the step beside the failed one stays with the fixer", async () => {
  const testFile = 'apps/web/app/routes/x.test.ts';
  const world = newWorld({
    gate: {typecheck: [1], 'verify-harness': [1]},
    gateOutput: {
      typecheck: 'src/a.ts: type error',
      'verify-harness': `${testFile}: shell lint`,
    },
  });
  const effects = worldEffects(world);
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

  expect(specs).toHaveLength(3);
  expect(specs[2]?.agent).not.toBe('security-test-writer');
  expect(outcome.isCommitted).toBe(true);
});

test('typecheck and the harness round run at once', async () => {
  const {context, effects} = maintainerGate();
  const typecheckStart = deferred();
  const harnessStart = deferred();
  const {runAsync} = effects;

  // Each answers only once the other has started, so one after the other hangs.
  effects.runAsync = async (command, args, options) => {
    const argv = argvOf({args, command});

    if (argv.includes('typecheck')) {
      typecheckStart.resolve(undefined);
      await harnessStart.promise;
    }

    if (argv.includes('.gaia/tests/verify-harness.sh')) {
      harnessStart.resolve(undefined);
      await typecheckStart.promise;
    }

    return runAsync(command, args, options);
  };

  expect(await runGate(context, 'fix', 'fix-1-1')).toMatchObject({
    isPassing: true,
  });
});

test.each<{
  failedStep: string;
  gate: World['gate'];
  logged: string[];
}>([
  {
    failedStep: 'typecheck',
    gate: {typecheck: [1], 'verify-harness': [1]},
    logged: ['verify-harness exit 1', 'typecheck exit 1'],
  },
  {
    failedStep: 'typecheck',
    gate: {typecheck: [1]},
    logged: ['verify-harness exit 0', 'typecheck exit 1'],
  },
  {
    failedStep: 'verify-harness',
    gate: {'verify-harness': [1]},
    logged: ['knip exit 0', 'verify-harness exit 1'],
  },
])(
  'the gate fails at $failedStep, logs $logged last and runs no suite',
  async ({failedStep, gate, logged}) => {
    const {context, effects, world} = maintainerGate(gate);
    const result = await runGate(context, 'fix', 'fix-1-1');
    const exits = [
      ...(effects.files.get(`${AUDIT}/gate-fix-1-1.log`) ?? '').matchAll(
        /===== (\S+ exit \d+)/g
      ),
    ].map(([, exit]) => exit);

    expect(result.failedStep).toBe(failedStep);
    expect(exits.slice(-2)).toEqual(logged);
    expect(ranGateSteps(world)).not.toContain('unit');
  }
);

test('a flow that runs the suite beside its fix reviews leaves it out of the gate', async () => {
  const {context, world} = maintainerGate();

  await runGate({...context, suite: newSuiteState()}, 'fix', 'fix-1-1');

  expect(ranGateSteps(world)).toEqual([
    'lint',
    'value-sets',
    'typecheck',
    'knip',
    'verify-harness',
  ]);
});
