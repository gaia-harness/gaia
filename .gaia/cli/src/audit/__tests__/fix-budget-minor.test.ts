import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import type {FlowContext} from '../state.js';
import {PROSE_SOURCE} from '../state.js';
import {fixWith, HEAD_FILES} from './fix-budget-harness.js';
import {stopsAtRerun} from './fix-drop-world.js';
import {
  commits,
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
  writer,
} from './fix-world.js';

describe.each<[string, Partial<FlowContext>]>([
  [
    'in the full loop',
    {loop: {isAuthored: () => true, isUnacceptedAuthored: () => true}},
  ],
  ['outside the full loop', {isUnacceptedAuthored: () => true}],
])('authored Minors past the budget %s', (_flow, overrides) => {
  const several = (): ReturnType<typeof finding>[] => [
    finding({severity: 'Minor'}),
    finding({file: 'src/b.ts', id: 'review#2', severity: 'Minor'}),
  ];

  test.each([
    {
      expected: ['open', 'open'],
      name: 'a path no finding claims among several reopens each for a later round',
      targets: several(),
    },
    {
      expected: ['scope-exceeded'],
      name: 'a lone Minor charged with the path is past its own budget',
      targets: [finding({severity: 'Minor'})],
    },
    {
      changes: ['src/a.ts', 'src/c.ts', 'src/d.ts'],
      entries: [
        {changed_paths: ['src/a.ts', 'src/d.ts'], disposition: 'fixed'},
      ],
      expected: ['scope-exceeded', 'open'],
      name: 'beside a claimed overrun, only its claimant is past its budget',
      targets: several(),
    },
  ])('$name', async ({changes, entries, expected, targets}) => {
    const world = newWorld({headFiles: HEAD_FILES});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: changes ?? ['src/a.ts', 'src/c.ts'],
        entries: entries ?? [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
        ],
      }),
      stopsAtRerun,
    ]);

    // The second round, when there is one, throws and leaves them as they are.
    await runFix(
      flowContext(effects, call, overrides),
      'round-1',
      targets
    ).catch(() => undefined);

    expect(targets.map((target) => target.outcome)).toEqual(expected);
  });
});

test("a Minor keeps its budget when its fix's own red security test marks it as security", async () => {
  const testFile = 'src/own.test.ts';
  const world = newWorld({
    gate: {unit: [1]},
    headFiles: HEAD_FILES,
    securityRuns: [1, 1],
  });
  const effects = worldEffects(world);
  const fix = fixer(world, effects, {
    behaviors: [{behavior: 'only owners read', kind: 'access'}],
  });
  const {call} = scriptedCalls([
    fix,
    writer(world, effects, {file: testFile, status: 'written'}),
    fix,
    // The gate's repair leaves the Minor's budget.
    fixer(world, effects, {changes: ['src/a.ts', 'src/c.ts']}),
  ]);
  const minor = finding({
    file: testFile,
    severity: 'Minor',
    summary: 'src/a.ts lets a stranger read',
  });
  const context = flowContext(effects, call, {
    isUnacceptedAuthored: () => true,
  });

  context.state.findings.push(minor);
  await runFix(context, 'round-1', [minor]);

  expect(minor).toMatchObject({isSecurity: true, outcome: 'scope-exceeded'});
  expect(commits(world)).toEqual([]);
});

describe('the Minor rule', () => {
  test('a review Minor off the own lines is recorded with no fixer call; a prose Minor still reaches the fixer', async () => {
    const minor = finding({severity: 'Minor'});
    const quiet = scriptedCalls([]);

    await runFix(flowContext(worldEffects(newWorld()), quiet.call), 'round-1', [
      minor,
    ]);

    expect(quiet.specs).toHaveLength(0);
    expect(minor.outcome).toBe('recorded');

    const prose = await fixWith(['src/a.ts'], {
      target: finding({severity: 'Minor', source: PROSE_SOURCE}),
    });

    await prose.run;
    expect(prose.specs).toHaveLength(1);
    expect(prose.target.outcome).toBe('fixed');
  });
});
