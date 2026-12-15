import {describe, expect, test} from 'vitest';
import {droppedNote, refuseRemadeDrops} from '../fix-drop.js';
import type {FixSession} from '../fix-session.js';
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
  writer,
} from './fix-world.js';

// A `linguist-generated` CLI bundle the pre-commit hook rebuilds.
const BUNDLE = '.gaia/cli/gaia';

const HEAD_FILES = {
  '.gaia/cli/src/x.ts': 'export const ten = 10;\n',
  '.gaia/cli/src/y.ts': 'export const eleven = 11;\n',
  '.gaia/manifest.json': JSON.stringify({files: {}}),
  [BUNDLE]: 'bundle\n',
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

  test("keeps a wider-than-budget finding's reason when git cannot list the change", async () => {
    const {effects, world} = treeWorld({headDiffExit: 128});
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

    await runFix(flowContext(effects, call), 'round-1', targets).catch(
      () => undefined
    );
    expect(targets[1]?.notes).toContain('cannot_fix: scope: needs a split');
  });

  test('drops a finding whose entry lists a path the drop puts back', async () => {
    const {effects, restored, world} = treeWorld();
    const targets = [finding(), second(), third()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        // The fake stages only the first path it is given.
        changes: ['src/e.ts', 'src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {
            changed_paths: ['src/a.ts', 'src/d.ts'],
            disposition: 'fixed',
            stale_references: ['docs/a.md'],
          },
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

    const context = flowContext(effects, call);

    await expect(runFix(context, 'round-1', targets)).resolves.toMatchObject({
      isCommitted: true,
    });
    // Its own fix was within budget: left open for a later run to retry.
    expect(targets.map((target) => target.outcome)).toEqual([
      'open',
      'scope-exceeded',
      'fixed',
    ]);
    expect(targets[0]?.notes.join(' ')).toContain(
      'dropped with a fix past its scope budget'
    );
    expect(
      context.state.findings.some((entry) => entry.file === 'docs/a.md')
    ).toBe(false);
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

  test('spends no second repair on a step the first gate repaired', async () => {
    const {effects, world} = treeWorld({gate: {unit: [1, 0, 1]}});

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
      fixer(world, effects, {
        changes: ['src/a.ts'],
        entries: [kept, {...charged, changed_paths: ['src/d.ts', 'src/c.ts']}],
      }),
    ]);

    await runFix(flowContext(effects, call), 'round-1', targets).catch(
      () => undefined
    );
    expect(commits(world)).toHaveLength(0);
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
    const targets = [finding(), second()];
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
    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toBeInstanceOf(AuditStop);

    expect(specs[1]?.prompt).toContain('fixes for review#2');
    expect(specs[1]?.prompt).toContain(
      'keep their entries in the result file unchanged'
    );
    expect(commits(world)).toHaveLength(0);
    // Refused as remade, before a budget check could charge the kept finding,
    // and parked named for the dropped finding's overrun.
    expect(targets[0]?.outcome).toBe('open');
    expect(targets[1]?.outcome).toBe('scope-exceeded');
  });

  test('tells a verifier continuation after a drop to keep the dropped entries', async () => {
    const {effects, world} = treeWorld({
      gate: {unit: [1]},
      verdicts: [[], ['missing-disposition: review#2'], []],
    });
    const kept = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
    const dropped = {
      changed_paths: ['src/d.ts', 'src/c.ts'],
      disposition: 'fixed',
      finding_class: 'defect/review#2',
    };
    const repair = {changes: ['src/a.ts'], entries: [kept, dropped]};
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [kept, dropped],
      }),
      fixer(world, effects, repair),
      fixer(world, effects, repair),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', [finding(), second()])
    ).resolves.toMatchObject({isCommitted: true});
    expect(specs[2]?.prompt).toContain(
      'keep their entries in the result file unchanged'
    );
  });

  test('says git could not list, not remade, when the listing fails', () => {
    const world = newWorld({headDiffExit: 128});
    const context = flowContext(worldEffects(world), scriptedCalls([]).call);
    const session = {
      context,
      dropped: {findings: [], paths: ['src/c.ts']},
    } as unknown as FixSession;

    expect(() => refuseRemadeDrops(session)).toThrow(
      'git could not list what the fix changed'
    );
  });

  test('claims no revert for a dropped finding that changed nothing', () => {
    const session = {
      dropped: {findings: [second()], paths: []},
    } as unknown as FixSession;

    expect(droppedNote(session)).not.toContain('were reverted');
    expect(droppedNote(session)).toContain('review#2 were dropped');
  });

  test('takes out an untracked file the dropped fix made and declared nowhere', async () => {
    const {effects, world} = treeWorld();
    const targets = [finding(), second()];
    const overrun = fixer(world, effects, {
      changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
      entries: [
        {changed_paths: ['src/a.ts'], disposition: 'fixed'},
        {
          changed_paths: ['src/d.ts', 'src/c.ts'],
          disposition: 'fixed',
          finding_class: 'defect/review#2',
        },
      ],
    });
    const {call} = scriptedCalls([
      (spec) => {
        world.untracked.push('src/d-helper.ts');

        return overrun(spec);
      },
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(world.gone).toContain('src/d-helper.ts');
  });

  test('keeps the other fix when no entry lists the bundle the dropped source rebuilt', async () => {
    const {effects, restored, world} = treeWorld({
      generated: {[BUNDLE]: 'set'},
    });
    const targets = [finding(), second()];
    const changes = ['src/a.ts', 'src/d.ts', '.gaia/cli/src/x.ts', BUNDLE];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes,
        declared: changes,
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', '.gaia/cli/src/x.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);

    await expect(
      runFix(
        flowContext(effects, call, {isMaintainerRepo: true}),
        'round-1',
        targets
      )
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets.map((target) => target.outcome)).toEqual([
      'fixed',
      'scope-exceeded',
    ]);
    expect(restored).toContain(BUNDLE);
  });

  test('puts back a bundle the dropped source rebuilt though a kept source shares it', async () => {
    const {effects, restored, world} = treeWorld({
      generated: {[BUNDLE]: 'set'},
    });
    const targets = [
      finding({file: '.gaia/cli/src/y.ts'}),
      finding({file: 'src/d.ts', id: 'review#2'}),
    ];
    const changes = [
      '.gaia/cli/src/y.ts',
      'src/d.ts',
      '.gaia/cli/src/x.ts',
      BUNDLE,
    ];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes,
        declared: changes,
        entries: [
          {changed_paths: ['.gaia/cli/src/y.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', '.gaia/cli/src/x.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);

    await expect(
      runFix(
        flowContext(effects, call, {isMaintainerRepo: true}),
        'round-1',
        targets
      )
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets.map((target) => target.outcome)).toEqual([
      'fixed',
      'scope-exceeded',
    ]);
    expect(restored).toContain(BUNDLE);
  });

  test('leaves the CLI bundles to the rebuild and keeps the other fix', async () => {
    const {effects, restored, world} = treeWorld({
      generated: {[BUNDLE]: 'set'},
    });
    const targets = [
      finding(),
      finding({file: '.gaia/cli/src/x.ts', id: 'review#2'}),
    ];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', '.gaia/cli/src/x.ts', 'src/c.ts', BUNDLE],
        entries: [
          {changed_paths: ['src/a.ts', BUNDLE], disposition: 'fixed'},
          {
            changed_paths: ['.gaia/cli/src/x.ts', 'src/c.ts', BUNDLE],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);

    await expect(
      runFix(
        flowContext(effects, call, {isMaintainerRepo: true}),
        'round-1',
        targets
      )
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets.map((target) => target.outcome)).toEqual([
      'fixed',
      'scope-exceeded',
    ]);
    // No kept source rebuilds it, so it goes back with the dropped source.
    expect(restored).toContain(BUNDLE);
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
    /** Paths the dropped entry lists beside its own. */
    sharedPaths?: string[];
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
      changes: [
        'src/a.ts',
        'src/d.ts',
        'src/c.ts',
        ...(overrides.sharedPaths ?? []),
      ],
      entries: [
        {
          changed_paths: overrides.otherPaths ?? ['src/a.ts'],
          disposition: 'fixed',
        },
        {
          changed_paths: [
            'src/d.ts',
            'src/c.ts',
            ...(overrides.sharedPaths ?? []),
          ],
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

  test('with a shared path a dropped entry also lists', async () => {
    const {run, world} = overrunBeside({
      otherPaths: ['src/a.ts', 'CHANGELOG.md'],
      sharedPaths: ['CHANGELOG.md'],
    });

    await expect(run).rejects.toBeInstanceOf(AuditStop);
    expect(commits(world)).toHaveLength(0);
  });

  test('with a path no entry lists that a kept and a dropped budget both cover', async () => {
    const {effects, world} = treeWorld();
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
    ).rejects.toBeInstanceOf(AuditStop);
    expect(commits(world)).toHaveLength(0);
  });

  test('with a path no entry lists that only a kept budget covers', async () => {
    const {effects, world} = treeWorld();
    const targets = [finding({summary: namingE}), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        // The fake stages only the first path it is given.
        changes: ['src/d.ts', 'src/a.ts', 'src/c.ts', 'src/e.ts'],
        declared: ['src/d.ts', 'src/a.ts', 'src/c.ts'],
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

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toBeInstanceOf(AuditStop);
    expect(commits(world)).toHaveLength(0);
  });

  test('with an untracked file no entry declares that a kept budget covers', async () => {
    const {effects, world} = treeWorld();
    const targets = [finding({summary: namingE}), second()];
    const overrun = fixer(world, effects, {
      changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
      entries: [
        {changed_paths: ['src/a.ts'], disposition: 'fixed'},
        {
          changed_paths: ['src/d.ts', 'src/c.ts'],
          disposition: 'fixed',
          finding_class: 'defect/review#2',
        },
      ],
    });
    const {call} = scriptedCalls([
      (spec) => {
        world.untracked.push('src/e.ts');

        return overrun(spec);
      },
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toBeInstanceOf(AuditStop);
    expect(commits(world)).toHaveLength(0);
  });

  test("with a reverted path a kept finding's budget reaches", async () => {
    const {effects, world} = treeWorld();
    const targets = [
      finding({summary: 'a defect reaching src/d.ts'}),
      second(),
    ];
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

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toBeInstanceOf(AuditStop);
    expect(commits(world)).toHaveLength(0);
  });

  test('named for the overrun when a kept fix leans on the dropped budget', async () => {
    const {effects, world} = treeWorld();
    const targets = [
      finding(),
      finding({file: 'src/d.ts', id: 'review#2', summary: namingE}),
    ];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/e.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts', 'src/e.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toBeInstanceOf(AuditStop);
    expect(commits(world)).toHaveLength(0);
    expect(targets.map((target) => target.outcome)).toEqual([
      'open',
      'scope-exceeded',
    ]);
  });

  test("with a manifest answer left for the dropped fix's new file", async () => {
    const {effects, world} = treeWorld();
    const manifest = '.gaia/manifest.json';
    const targets = [finding(), second()];

    effects.files.set(
      `/tree/${manifest}`,
      JSON.stringify({files: {'src/new.ts': {ship: true}}})
    );
    effects.files.set('/tree/src/new.ts', 'export const added = 1;\n');
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', manifest, 'src/d.ts', 'src/new.ts'],
        entries: [
          {changed_paths: ['src/a.ts', manifest], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/new.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);

    await expect(
      runFix(
        flowContext(effects, call, {isMaintainerRepo: true}),
        'round-1',
        targets
      )
    ).rejects.toBeInstanceOf(AuditStop);
    expect(commits(world)).toHaveLength(0);
    expect(targets.map((target) => target.outcome)).toEqual([
      'open',
      'scope-exceeded',
    ]);
  });

  test('with security behaviors a gate repair left out of the result', async () => {
    const {effects, world} = treeWorld({gate: {unit: [1]}});

    effects.files.set('/tree/apps/web/package.json', '{}');
    const kept = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
    const charged = {disposition: 'fixed', finding_class: 'defect/review#2'};
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [{behavior: 'only owners read', kind: 'access'}],
        changes: ['src/a.ts', 'src/d.ts'],
        entries: [kept, {...charged, changed_paths: ['src/d.ts']}],
      }),
      writer(world, effects, {reason: 'no seam', status: 'not-testable'}),
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [kept, {...charged, changed_paths: ['src/d.ts', 'src/c.ts']}],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toBeInstanceOf(AuditStop);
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
