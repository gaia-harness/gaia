import {describe, expect, test} from 'vitest';
import type {ProcessResult} from '../../util/run-process.js';
import {runFix} from '../fix.js';
import {runGate} from '../gate.js';
import {argvOf, ok} from './fake-effects.js';
import {
  AUDIT,
  commits,
  finding,
  fixer,
  flowContext,
  newWorld,
  ranGateSteps,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import {readEvents} from './gate-events.js';

describe('the unused-export check in the fix tier', () => {
  test('a fix that leaves an unused export is repaired once and then commits', async () => {
    const world = newWorld({
      gate: {knip: [1, 1]},
      gateOutput: {knip: '    index.ts\texports\tleftOver'},
    });
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
    ]);

    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(specs[1]?.prompt).toContain('failed at its knip step');
    expect(effects.files.get(`${AUDIT}/gate-fix-1-1.log`)).toContain(
      'leftOver'
    );
    expect(ranGateSteps(world).slice(0, 9)).toEqual([
      'lint',
      'value-sets',
      'typecheck',
      'knip',
      'knip',
      'lint',
      'value-sets',
      'typecheck',
      'knip',
    ]);
    expect(outcome.isCommitted).toBe(true);
    expect(commits(world)).toHaveLength(1);
  });

  test('a failure beside the typecheck that passes alone does not fail the gate', async () => {
    const world = newWorld({changed: ['src/a.ts'], gate: {knip: [1]}});
    const effects = worldEffects(world);

    const result = await runGate(
      flowContext(effects, scriptedCalls([]).call),
      'fix',
      'fix-1-1'
    );

    expect(result.isPassing).toBe(true);
    expect(ranGateSteps(world)).toEqual([
      'lint',
      'value-sets',
      'typecheck',
      'knip',
      'knip',
      'unit',
    ]);
  });

  const gateWith = async (knip: ProcessResult) => {
    const world = newWorld({changed: ['src/a.ts']});
    const effects = worldEffects(world);
    const {files, runAsync} = effects;

    effects.runAsync = async (command, args, options) =>
      args.includes('.gaia/scripts/push-knip.sh') ? knip : (
        runAsync(command, args, options)
      );

    const result = await runGate(
      flowContext(effects, scriptedCalls([]).call),
      'fix',
      'fix-1-1'
    );
    const event = readEvents(files, AUDIT).find(({kind}) => kind === 'gate');

    return {isPassing: result.isPassing, ...event};
  };

  test.each<[string, ProcessResult]>([
    [
      'no knip is installed',
      ok('SKIP  knip apps/web: knip is not installed (run pnpm install)\n'),
    ],
    ['the change touches no package with knip', ok()],
    [
      "the branch's script predates the working-tree mode",
      {exitCode: 2, stderr: 'usage: bash push-knip.sh', stdout: ''},
    ],
    [
      'the branch has no such script',
      {exitCode: 127, stderr: 'No such file or directory', stdout: ''},
    ],
  ])('is logged as skipped, not passed, when %s', async (_, knip) => {
    const gate = await gateWith(knip);

    expect(gate.isPassing).toBe(true);
    expect(gate.skipped).toBe('knip');
    expect(gate.passed).toBe('lint,value-sets,typecheck,unit');
  });

  test('a finding that already stands on the merge base passes', async () => {
    const gate = await gateWith(
      ok(
        'old  index.ts\nPRE-EXISTING  knip apps/web: every finding above is also on merge base\n'
      )
    );

    expect(gate.isPassing).toBe(true);
    expect(gate.passed).toBe('lint,value-sets,typecheck,knip,unit');
  });

  test('runs in the audited tree', async () => {
    const world = newWorld({changed: ['src/a.ts']});
    const effects = worldEffects(world);

    await runGate(
      flowContext(effects, scriptedCalls([]).call),
      'fix',
      'fix-1-1'
    );

    const knip = effects.runs.find((run) =>
      argvOf(run).includes('--working-tree')
    );

    expect(knip?.options?.cwd).toBe('/tree');
  });
});
