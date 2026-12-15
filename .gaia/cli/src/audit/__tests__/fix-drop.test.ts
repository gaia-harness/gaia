import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {AuditStop} from '../model.js';
import type {World} from './fix-world.js';
import {
  commits,
  finding,
  fixer,
  flowContext,
  newWorld,
  ranGateSteps,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const HEAD_FILES = {
  'src/a.ts': 'export const one = 1;\n',
  'src/c.ts': 'export const unrelated = 2;\n',
  'src/d.ts': 'export const four = 4;\n',
  'src/e.ts': 'export const five = 5;\n',
};

// The world keeps no trees: a restore of a HEAD file puts its HEAD content
// back and takes it off the changed list.
const treeWorld = (overrides: Partial<World> = {}) => {
  const world = newWorld({headFiles: HEAD_FILES, ...overrides});
  const effects = worldEffects(world);
  const {files, run} = effects;
  const restored: string[] = [];

  effects.run = (command, args, options) => {
    const result = run(command, args, options);
    const file = args.at(-1) ?? '';
    const head = Object.entries(HEAD_FILES).find(([name]) =>
      file.endsWith(`:${name}`)
    );

    if (args.includes('cat-file') && head !== undefined) {
      return {...result, exitCode: 0};
    }

    if (args.includes('restore')) {
      restored.push(file);
      files.set(`/tree/${file}`, HEAD_FILES[file as 'src/a.ts']);
      world.changed = world.changed.filter((other) => other !== file);
    }

    return result;
  };

  for (const [file, text] of Object.entries(HEAD_FILES)) {
    files.set(`/tree/${file}`, text);
  }

  return {effects, restored, world};
};

const second = (): ReturnType<typeof finding> =>
  finding({file: 'src/d.ts', id: 'review#2'});
// A summary naming src/e.ts puts it in the finding's budget.
const namingE = 'a defect reaching src/e.ts';
const third = (): ReturnType<typeof finding> =>
  finding({file: 'src/e.ts', id: 'review#3'});

describe('a fix past one finding’s budget', () => {
  test("drops that finding's fix alone and commits the other", async () => {
    const {effects, restored, world} = treeWorld();
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);
    const outcome = await runFix(
      flowContext(effects, call),
      'round-1',
      targets
    );

    expect(outcome).toMatchObject({isCommitted: true});
    expect(outcome.abandoned).toBeUndefined();
    expect(commits(world)).toHaveLength(1);
    expect(targets.map((target) => target.outcome)).toEqual([
      'fixed',
      'scope-exceeded',
    ]);
    expect(
      restored.toSorted((left, right) => left.localeCompare(right))
    ).toEqual(['src/c.ts', 'src/d.ts']);
    expect(targets[1]?.notes.join(' ')).not.toContain('src/c.ts');
  });

  test('drops a finding the fixer returned as wider than its budget, and commits the other', async () => {
    const {effects, restored, world} = treeWorld();
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            disposition: 'cannot_fix',
            finding_class: 'defect/review#2',
            reason: 'scope: needs a split',
          },
        ],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets.map((target) => target.outcome)).toEqual([
      'fixed',
      'scope-exceeded',
    ]);
    expect(restored).toEqual([]);
  });

  test('drops a finding whose entry lists a path the drop puts back', async () => {
    const {effects, restored, world} = treeWorld();
    const targets = [finding(), second(), third()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        // The fake stages only the first path it is given.
        changes: ['src/e.ts', 'src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts', 'src/d.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
          {
            changed_paths: ['src/e.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#3',
          },
        ],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets.map((target) => target.outcome)).toEqual([
      'scope-exceeded',
      'scope-exceeded',
      'fixed',
    ]);
    expect(
      restored.toSorted((left, right) => left.localeCompare(right))
    ).toEqual(['src/a.ts', 'src/c.ts', 'src/d.ts']);
  });

  test('gates the kept fixes again when a gate repair goes past a budget', async () => {
    const {effects, restored, world} = treeWorld({gate: {unit: [1]}});

    effects.files.set('/tree/apps/web/package.json', '{}');
    const kept = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
    const charged = {disposition: 'fixed', finding_class: 'defect/review#2'};
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts'],
        entries: [kept, {...charged, changed_paths: ['src/d.ts']}],
      }),
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [kept, {...charged, changed_paths: ['src/d.ts', 'src/c.ts']}],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets.map((target) => target.outcome)).toEqual([
      'fixed',
      'scope-exceeded',
    ]);
    expect(ranGateSteps(world).filter((step) => step === 'unit')).toHaveLength(
      3
    );
    expect(
      restored.toSorted((left, right) => left.localeCompare(right))
    ).toEqual(['src/c.ts', 'src/d.ts']);
  });

  test("keeps a path no entry lists while a kept finding's budget covers it", async () => {
    const {effects, restored, world} = treeWorld();
    const targets = [
      finding({summary: namingE}),
      finding({file: 'src/d.ts', id: 'review#2', summary: namingE}),
    ];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        // The fake stages only the first path it is given.
        changes: ['src/d.ts', 'src/a.ts', 'src/c.ts', 'src/e.ts'],
        entries: [
          {changed_paths: ['src/a.ts', 'src/c.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets.map((target) => target.outcome)).toEqual([
      'scope-exceeded',
      'fixed',
    ]);
    expect(
      restored.toSorted((left, right) => left.localeCompare(right))
    ).toEqual(['src/a.ts', 'src/c.ts']);
  });

  test("puts back a dropped finding's edit to a path it never declared", async () => {
    const {effects, restored, world} = treeWorld();
    const targets = [finding({summary: namingE}), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        // The fake stages only the first path it is given.
        changes: ['src/d.ts', 'src/a.ts', 'src/c.ts', 'src/e.ts'],
        declared: ['src/d.ts', 'src/a.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts', 'src/c.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets.map((target) => target.outcome)).toEqual([
      'scope-exceeded',
      'fixed',
    ]);
    expect(restored).toContain('src/e.ts');
  });

  test('abandons the round when a gate repair remakes a dropped fix', async () => {
    const {effects, world} = treeWorld({gate: {unit: [1]}});
    const targets = [
      finding({summary: 'a defect reaching src/d.ts'}),
      second(),
    ];
    const kept = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
    const dropped = {disposition: 'fixed', finding_class: 'defect/review#2'};
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [kept, {...dropped, changed_paths: ['src/d.ts', 'src/c.ts']}],
      }),
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts'],
        entries: [kept, {...dropped, changed_paths: ['src/d.ts']}],
      }),
    ]);
    const outcome = await runFix(
      flowContext(effects, call),
      'round-1',
      targets
    );

    expect(specs[1]?.prompt).toContain('fixes for review#2');
    expect(outcome.isCommitted).toBe(false);
    expect(commits(world)).toHaveLength(0);
  });

  test("records no stale line for a dropped finding's reverted fix", async () => {
    const {effects, world} = treeWorld();
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
            stale_references: ['docs/d.md'],
          },
        ],
      }),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', targets);

    expect(targets[1]?.outcome).toBe('scope-exceeded');
    expect(
      context.state.findings.some((entry) => entry.file === 'docs/d.md')
    ).toBe(false);
  });
});

// Two findings, the second past its budget through src/c.ts.
const overrunBeside = (
  overrides: {
    behaviors?: {behavior: string; kind: string}[];
    isSecurity?: boolean;
    otherPaths?: string[];
  } = {}
) => {
  const {effects, world} = treeWorld();
  const targets = [
    finding({isSecurity: overrides.isSecurity ?? false}),
    second(),
  ];
  const {call} = scriptedCalls([
    fixer(world, effects, {
      behaviors: overrides.behaviors,
      changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
      entries: [
        {
          changed_paths: overrides.otherPaths ?? ['src/a.ts'],
          disposition: 'fixed',
        },
        {
          changed_paths: ['src/d.ts', 'src/c.ts'],
          disposition: 'fixed',
          finding_class: 'defect/review#2',
        },
      ],
    }),
  ]);

  return {
    run: runFix(flowContext(effects, call), 'round-1', targets),
    targets,
    world,
  };
};

describe('a fix no finding’s drop can isolate resets the whole round', () => {
  test.each([
    ['a security target', {isSecurity: true}],
    [
      'declared security behaviors',
      {behaviors: [{behavior: 'only owners read', kind: 'access'}]},
    ],
    ['every target dropped', {otherPaths: ['src/a.ts', 'src/c.ts']}],
  ])('with %s', async (_kind, overrides) => {
    const {run, world} = overrunBeside(overrides);

    await expect(run).rejects.toBeInstanceOf(AuditStop);
    expect(commits(world)).toHaveLength(0);
  });

  test('with a path no entry lists beside an unbudgeted target', async () => {
    const {effects, world} = treeWorld();
    const targets = [
      finding(),
      finding({file: 'unit', id: 'ci#1', source: 'ci'}),
    ];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: [],
            disposition: 'fixed',
            finding_class: 'defect/ci#1',
          },
        ],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toBeInstanceOf(AuditStop);
    expect(commits(world)).toHaveLength(0);
  });
});
