import {describe, expect, test} from 'vitest';
import {changelogScopeCheck} from '../fix-companions.js';
import {runFix} from '../fix.js';
import {AuditStop} from '../model.js';
import {hasWord, namesFile} from '../names-file.js';
import type {FlowContext} from '../state.js';
import {PROSE_SOURCE} from '../state.js';
import {stopsAtRerun} from './fix-drop-world.js';
import type {World} from './fix-world.js';
import {
  AUDIT,
  commits,
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
  writer,
} from './fix-world.js';

const park = async (run: Promise<unknown>): Promise<AuditStop> => {
  const stop = await run.catch((error: unknown) => error);

  expect(stop).toBeInstanceOf(AuditStop);

  return stop as AuditStop;
};

const HEAD_FILES = {
  'src/a.test.ts': "import {oldName} from './a.js';\n",
  'src/a.ts': 'export const oldName = 1;\n',
  'src/b.ts': "import {oldName} from './a.js';\n",
  'src/c.ts': 'export const unrelated = 2;\n',
  'src/d.ts': '// reads oldName from the config\n',
};

type Entries = NonNullable<NonNullable<Parameters<typeof fixer>[2]>['entries']>;

/** One fix of `target` whose fixer changes `changes`, against HEAD_FILES. */
const fixWith = async (
  changes: string[],
  {
    entries,
    isMaintainerRepo = false,
    target = finding(),
    world = newWorld({headFiles: HEAD_FILES}),
  }: {
    entries?: Entries;
    isMaintainerRepo?: boolean;
    target?: ReturnType<typeof finding>;
    world?: World;
  } = {}
) => {
  const effects = worldEffects(world);

  effects.files.set('/tree/src/a.ts', 'export const newName = 1;\n');
  const {call, specs} = scriptedCalls([
    fixer(world, effects, {
      changes,
      entries: entries ?? [{changed_paths: changes, disposition: 'fixed'}],
    }),
  ]);
  const context = flowContext(effects, call, {isMaintainerRepo});
  const run = runFix(context, 'round-1', [target]);

  return {context, effects, run, specs, target, world};
};

// A held-out test's repair of src/c.ts beside a Major whose entry lists
// `budgetedPaths`.
const heldOutRepair = async (budgetedPaths: string[]) => {
  const world = newWorld({headFiles: HEAD_FILES});
  const effects = worldEffects(world);
  const {call} = scriptedCalls([
    fixer(world, effects, {
      changes: ['src/a.ts', 'src/c.ts'],
      entries: [
        {changed_paths: budgetedPaths, disposition: 'fixed'},
        {
          changed_paths: ['src/c.ts'],
          disposition: 'fixed',
          finding_class: 'defect/security-test-1#1',
        },
      ],
    }),
  ]);

  return runFix(flowContext(effects, call), 'round-1', [
    finding(),
    finding({
      file: 'src/x.test.ts',
      id: 'security-test-1#1',
      source: 'security-test-1',
    }),
  ]);
};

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

describe('the fix budget', () => {
  test.each([
    ['a direct caller', 'src/b.ts'],
    ['a test that names the file', 'src/a.test.ts'],
  ])('a fix that also changes %s commits', async (_kind, other) => {
    const {run, world} = await fixWith(['src/a.ts', other]);

    await expect(run).resolves.toMatchObject({isCommitted: true});
    expect(commits(world)).toHaveLength(1);
  });

  test('a declared rename sweeps a file that held the old name', async () => {
    const {run} = await fixWith(['src/a.ts', 'src/d.ts'], {
      entries: [
        {
          changed_paths: ['src/a.ts', 'src/d.ts'],
          disposition: 'fixed',
          renamed: [{from: 'oldName', to: 'newName'}],
        },
      ],
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test('a route file cited by a unique basename commits', async () => {
    const route = 'app/routes/_public.$id.tsx';
    const {run} = await fixWith(['src/a.ts', route], {
      target: finding({summary: 'see _public.$id.tsx:42'}),
      world: newWorld({
        headFiles: {...HEAD_FILES, [route]: 'export default 1;\n'},
      }),
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test.each(['./', '.../', '…/'])(
    'a file cited by line behind a leading %s commits',
    async (prefix) => {
      const sibling = 'tools/audit/siblings.ts';
      const {run} = await fixWith(['src/a.ts', sibling], {
        target: finding({summary: `see ${prefix}audit/siblings.ts:188`}),
        world: newWorld({
          headFiles: {...HEAD_FILES, [sibling]: 'export default 1;\n'},
        }),
      });

      await expect(run).resolves.toMatchObject({isCommitted: true});
    }
  );

  test('a new file the finding names commits', async () => {
    const {run} = await fixWith(['src/a.ts', 'src/split.ts'], {
      target: finding({direction: 'move the parser into src/split.ts'}),
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test.each([
    ['an unrelated file', 'src/c.ts'],
    ['a file the old name sat in, with no rename declared', 'src/d.ts'],
    ['a new file the finding does not name', 'src/split.ts'],
  ])(
    'a fix that changes %s parks scope-exceeded and commits nothing',
    async (_kind, other) => {
      const {context, run, target, world} = await fixWith(['src/a.ts', other]);
      const stop = await run.catch((error: unknown) => error);

      expect(stop).toBeInstanceOf(AuditStop);
      expect((stop as AuditStop).message).toMatch(
        new RegExp(`a fix went past its scope budget: .+ changed ${other}$`)
      );
      expect(target.outcome).toBe('scope-exceeded');
      expect(commits(world)).toHaveLength(0);
      expect(context.state.fixes[0]?.isCommitted).toBe(false);
    }
  );

  describe('a generated file the fix rebuilt', () => {
    const source = '.gaia/cli/src/audit/a.ts';
    const bundle = '.gaia/cli/gaia';
    const other = '.gaia/cli/src/audit/other.ts';
    const rebuilt = async (
      changes: string[],
      {
        bundleText = 'bundle\n',
        generatedExit = 0,
        isMaintainerRepo = true,
        mark = 'set',
        pullRequestChanged = ['src/a.ts'],
        target = finding({file: source}),
      } = {}
    ) =>
      fixWith(changes, {
        isMaintainerRepo,
        target,
        world: newWorld({
          generated: {[bundle]: mark},
          generatedExit,
          headFiles: {
            ...HEAD_FILES,
            [bundle]: bundleText,
            [other]: '2\n',
            [source]: '1\n',
          },
          pullRequestChanged,
        }),
      });

    test.each(['set', 'true'])(
      'commits beside the in-budget change to the src folder beside it, marked %s',
      async (mark) => {
        const {run, world} = await rebuilt([source, bundle], {mark});

        await expect(run).resolves.toMatchObject({isCommitted: true});
        expect(commits(world)).toHaveLength(1);
      }
    );

    test('is charged beside an out-of-budget change to the src folder beside it', async () => {
      const {effects, run, world} = await rebuilt([other, bundle]);

      await park(run);
      expect(
        (effects.files.get(`${AUDIT}/events.jsonl`) ?? '')
          .split('\n')
          .find((line) => line.includes('"fix-abandoned"'))
      ).toContain(bundle);
      expect(commits(world)).toHaveLength(0);
    });

    test.each([
      {
        changes: ['src/a.ts', bundle],
        isMaintainerRepo: true,
        name: 'with no change to the src folder beside it',
        target: finding(),
      },
      {
        changes: ['.gaia/cli/templates/a.md', bundle],
        isMaintainerRepo: true,
        name: 'beside a change in its folder outside src',
        target: finding({file: '.gaia/cli/templates/a.md'}),
      },
      {
        changes: [source, bundle],
        isMaintainerRepo: false,
        name: 'outside the maintainer repository',
        target: finding({file: source}),
      },
      {changes: [bundle], name: 'with only the bundle changed'},
      {
        bundleText: "run('src/a.ts');\n",
        changes: ['src/a.ts', bundle],
        name: 'with no source change, though its text names the finding file',
        target: finding(),
      },
      {
        changes: ['src/a.ts', bundle],
        name: 'with no source change, though the pull request changed the bundle',
        pullRequestChanged: ['src/a.ts', bundle],
        target: finding(),
      },
      {
        changes: ['src/a.ts', bundle],
        name: 'with no source change, for a finding that names no file',
        pullRequestChanged: ['src/a.ts', bundle],
        target: finding({file: ''}),
      },
      {changes: [source, bundle], mark: 'false', name: 'marked false'},
      {changes: [source, bundle], mark: 'unset', name: 'marked unset'},
    ])('parks $name', async ({changes, ...options}) => {
      const {run, world} = await rebuilt(changes, options);
      const stop = await park(run);

      expect(stop.message).toMatch(new RegExp(`changed ${bundle}$`));
      expect(commits(world)).toHaveLength(0);
    });

    test('abandons without parking when its attributes cannot be read', async () => {
      const {context, run, world} = await rebuilt([source, bundle], {
        generatedExit: 1,
        pullRequestChanged: [source, bundle],
      });

      await expect(run).resolves.toMatchObject({isCommitted: false});
      expect(context.state.fixes[0]?.outcome).toContain(
        'git could not read which changed files are generated'
      );
      expect(commits(world)).toHaveLength(0);
    });
  });

  test.each(['.gaia/release-exclude', '.gaia/retired-paths-allowlist.tsv'])(
    'the path list %s naming the file is not a caller of it',
    async (list) => {
      const {run, world} = await fixWith(['src/a.ts', list], {
        world: newWorld({headFiles: {...HEAD_FILES, [list]: 'src/a.ts\n'}}),
      });

      await expect(run).rejects.toThrow('went past its scope budget');
      expect(commits(world)).toHaveLength(0);
    }
  );

  test("a security finding's park keeps the path out of the reason", async () => {
    const {run} = await fixWith(['src/a.ts', 'src/c.ts'], {
      target: finding({isSecurity: true}),
    });
    const stop = await run.catch((error: unknown) => error);

    expect((stop as AuditStop).message).toContain('(recorded locally)');
    expect((stop as AuditStop).message).not.toContain('src/c.ts');
  });

  test.each<{
    entries?: Entries;
    held: string;
    shown: string;
    targets: ReturnType<typeof finding>[];
  }>([
    {
      held: 'the only finding, on a path past the budget',
      shown: '(recorded locally)',
      targets: [finding({isSecurity: true})],
    },
    {
      entries: [
        {changed_paths: ['src/a.ts', 'src/c.ts'], disposition: 'fixed'},
        {disposition: 'fixed', finding_class: 'defect/review#2'},
      ],
      held: 'a finding other than the one that claims the path',
      shown: '(recorded locally)',
      targets: [finding(), finding({id: 'review#2', isSecurity: true})],
    },
    {
      held: 'a finding with no budget of its own',
      shown: '(recorded locally)',
      targets: [
        finding(),
        finding({
          file: 'Unit Tests',
          id: 'review#2',
          isSecurity: true,
          source: 'ci',
        }),
      ],
    },
    {
      entries: [
        {
          changed_paths: ['src/a.ts', 'src/c.ts'],
          disposition: 'cannot_fix',
          reason: 'scope: the repair also needs src/c.ts',
        },
      ],
      held: 'returned as wider than its budget, naming the path',
      shown: 'a fix needs more than its scope budget',
      targets: [finding({isSecurity: true})],
    },
  ])(
    'no changed path is named when the security finding is $held',
    async ({entries, shown, targets}) => {
      const changes = ['src/a.ts', 'src/c.ts'];
      const world = newWorld({headFiles: HEAD_FILES});
      const effects = worldEffects(world);
      const {call} = scriptedCalls([
        fixer(world, effects, {
          changes,
          entries: entries ?? [{changed_paths: changes, disposition: 'fixed'}],
        }),
        stopsAtRerun,
      ]);
      const context = flowContext(effects, call);
      const stop: unknown = await runFix(context, 'round-1', targets).catch(
        (error: unknown) => error
      );
      // The comment prints both.
      const published = [String(stop), ...context.state.tests].join('\n');

      expect(stop).toBeInstanceOf(Error);
      expect(published).toContain(shown);
      expect(published).not.toContain('src/c.ts');
    }
  );

  test('a non-ASCII file the fix changes is inside its own budget', async () => {
    const file = 'src/café.ts';
    const {run} = await fixWith([file], {
      target: finding({file}),
      world: newWorld({headFiles: {...HEAD_FILES, [file]: ''}}),
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test('the file of a security finding the run holds stays out of the reason', async () => {
    const world = newWorld({headFiles: HEAD_FILES});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {changes: ['src/a.ts', 'src/c.ts']}),
    ]);
    const context = flowContext(effects, call);

    context.state.findings.push(
      finding({file: 'src/c.ts', id: 'review#9', isSecurity: true})
    );
    const stop = await park(runFix(context, 'round-1', [finding()]));

    expect(stop.message).toContain('(recorded locally)');
    expect(stop.message).not.toContain('src/c.ts');
  });

  test.each<{
    changes?: string[];
    entries?: Entries;
    held: Parameters<typeof finding>[0];
    scenario: string;
    targets?: ReturnType<typeof finding>[];
  }>([
    {held: {file: 'src/c.ts'}, scenario: 'still open'},
    {held: {file: 'src/c.ts', outcome: 'fixed'}, scenario: 'already fixed'},
    {held: {file: 'src/c.ts', outcome: 'recorded'}, scenario: 'only recorded'},
    {held: {file: './src/c.ts'}, scenario: 'cited under another spelling'},
    {
      held: {file: 'Src/C.ts', trackedFile: 'src/c.ts'},
      scenario: 'tied to the path by its tracked file',
    },
    {held: {file: ''}, scenario: 'naming no file, so covering every file'},
    {
      changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
      held: {file: 'src/c.ts'},
      scenario: 'on the second path past the budget',
    },
    {
      entries: [{changed_paths: ['src/a.ts'], disposition: 'fixed'}],
      held: {file: 'src/c.ts'},
      scenario: 'on a path no finding claims',
      targets: [finding(), finding({file: 'src/b.ts', id: 'review#2'})],
    },
    {
      entries: [
        {disposition: 'cannot_fix', reason: 'scope: also needs src/c.ts'},
      ],
      held: {file: 'src/c.ts'},
      scenario: 'on the file a too-wide repair names',
    },
  ])(
    'the park reason never names the file of an untargeted security finding $scenario',
    async ({
      changes = ['src/a.ts', 'src/c.ts'],
      entries,
      held,
      targets = [finding()],
    }) => {
      const world = newWorld({headFiles: HEAD_FILES});
      const effects = worldEffects(world);
      const {call} = scriptedCalls([fixer(world, effects, {changes, entries})]);
      const context = flowContext(effects, call);

      context.state.findings.push(
        finding({id: 'review#9', isSecurity: true, ...held})
      );
      const stop = await park(runFix(context, 'round-1', targets));

      expect(stop.message).toContain('scope budget');
      expect(stop.message).not.toContain('c.ts');
    }
  );

  test('a fixer that judges the repair wider than its budget parks scope-exceeded', async () => {
    const {run, target} = await fixWith(['src/a.ts'], {
      entries: [{disposition: 'cannot_fix', reason: 'scope: needs a split'}],
    });

    await expect(run).rejects.toThrow('a fix needs more than its scope budget');
    expect(target.outcome).toBe('scope-exceeded');
  });

  test('the scope prefix is read in any case', async () => {
    const {run, target} = await fixWith(['src/a.ts'], {
      entries: [{disposition: 'cannot_fix', reason: 'Scope : needs a split'}],
    });
    const stop = await park(run);

    expect(stop.message).toContain('a fix needs more than its scope budget');
    expect(target.outcome).toBe('scope-exceeded');
  });
});

describe('what has no budget, and what is left for follow-up', () => {
  test('a CI failure, whose file is a check name, commits its repair', async () => {
    const {run} = await fixWith(['src/c.ts'], {
      target: finding({file: 'Unit Tests', id: 'review#1', source: 'ci'}),
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test('a sibling in a file the pull request did not change is recorded with no fixer call', async () => {
    const sibling = finding({file: 'src/c.ts', isSibling: true});
    const quiet = scriptedCalls([]);

    await runFix(flowContext(worldEffects(newWorld()), quiet.call), 'round-1', [
      sibling,
    ]);

    expect(quiet.specs).toHaveLength(0);
    expect(sibling.outcome).toBe('recorded');
  });

  test('a sibling path the fixer reports is recorded as a finding', async () => {
    const {context, run} = await fixWith(['src/a.ts'], {
      entries: [
        {
          changed_paths: ['src/a.ts'],
          disposition: 'fixed',
          siblings: ['src/c.ts'],
        },
      ],
    });

    await run;

    expect(context.state.findings).toEqual([
      expect.objectContaining({file: 'src/c.ts', outcome: 'recorded'}),
    ]);
  });
});

describe('findings with no budget', () => {
  test('a CI entry returned as wider than a budget does not park', async () => {
    const {run} = await fixWith(['src/c.ts'], {
      entries: [{disposition: 'cannot_fix', reason: 'scope: in src/c.ts'}],
      target: finding({file: 'Unit Tests', source: 'ci'}),
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test("a held-out test's repair is not charged to the budgeted finding beside it", async () => {
    await expect(heldOutRepair(['src/a.ts'])).resolves.toMatchObject({
      isCommitted: true,
    });
  });

  test("a held-out test's repair is not charged to a budgeted entry that lists it too", async () => {
    await expect(
      heldOutRepair(['src/a.ts', 'src/c.ts'])
    ).resolves.toMatchObject({isCommitted: true});
  });

  test("a failed red fix is reverted, so a held-out test's repair parks nothing", async () => {
    const testFile = 'src/x.test.ts';
    const world = newWorld({
      headFiles: HEAD_FILES,
      securityRuns: [1, 1],
      writerDelta: ['src/c.ts'],
    });
    const effects = worldEffects(world);
    const before = 'export const unrelated = 2;\n';
    const {files, run} = effects;

    // The world keeps no trees, so the restore of the red fix's path is played here.
    effects.run = (command, args, options) => {
      const result = run(command, args, options);

      if (args.includes('cat-file') && args.at(-1)?.endsWith(':src/c.ts')) {
        return {...result, exitCode: 0};
      }

      if (args.includes('restore') && args.at(-1) === 'src/c.ts') {
        files.set('/tree/src/c.ts', before);
        world.changed = world.changed.filter((file) => file !== 'src/c.ts');
      }

      return result;
    };
    files.set('/tree/src/c.ts', before);
    const redFix = fixer(world, effects, {changes: ['src/a.ts', 'src/c.ts']});
    const {call} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [{behavior: 'only owners read', kind: 'access'}],
      }),
      writer(world, effects, {file: testFile, status: 'written'}),
      (spec) => {
        files.set('/tree/src/c.ts', 'export const guarded = 2;\n');

        return redFix(spec);
      },
    ]);
    const target = finding({severity: 'Critical'});

    await expect(
      runFix(flowContext(effects, call), 'round-1', [target])
    ).resolves.toMatchObject({isCommitted: true});
    expect(target.outcome).not.toBe('scope-exceeded');
    expect(files.get('/tree/src/c.ts')).toBe(before);
  });

  test('a file a failed red fix created is reverted, and the repair beside it still commits', async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      securityRuns: [1, 1],
      writerDelta: ['src/new.ts'],
    });
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [{behavior: 'only owners read', kind: 'access'}],
      }),
      writer(world, effects, {file: 'src/x.test.ts', status: 'written'}),
      fixer(world, effects, {changes: ['src/a.ts', 'src/new.ts']}),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', [
        finding({severity: 'Critical'}),
      ])
    ).resolves.toMatchObject({isCommitted: true});
    expect(world.gone).toContain('src/new.ts');
    expect(world.staged).not.toContain('src/new.ts');
  });

  test.each([
    ['git restore', 'restore', 0],
    ['the removal of a new file', 'rm', 1],
  ])(
    'a failed red fix whose revert fails in %s commits nothing',
    async (_kind, failing, heldExit) => {
      const world = newWorld({
        headFiles: HEAD_FILES,
        securityRuns: [1, 1],
        writerDelta: ['src/c.ts'],
      });
      const effects = worldEffects(world);
      const {run} = effects;

      effects.run = (command, args, options) => {
        const result = run(command, args, options);

        if (args.includes('cat-file') && args.at(-1)?.endsWith(':src/c.ts')) {
          return {...result, exitCode: heldExit};
        }

        return (
            (command === failing || args.includes(failing)) &&
              args.at(-1)?.endsWith('src/c.ts') === true
          ) ?
            {...result, exitCode: 1}
          : result;
      };
      const {call} = scriptedCalls([
        fixer(world, effects, {
          behaviors: [{behavior: 'only owners read', kind: 'access'}],
        }),
        writer(world, effects, {file: 'src/x.test.ts', status: 'written'}),
        fixer(world, effects, {changes: ['src/a.ts', 'src/c.ts']}),
      ]);

      await expect(
        runFix(flowContext(effects, call), 'round-1', [
          finding({severity: 'Critical'}),
        ])
      ).resolves.toMatchObject({
        abandoned: {message: expect.stringContaining('was not restored')},
        isCommitted: false,
      });
      expect(commits(world)).toHaveLength(0);
    }
  );

  test('a path another budgeted finding holds commits, whichever entry lists it', async () => {
    const changes = ['src/a.ts', 'src/c.ts'];
    const world = newWorld({headFiles: HEAD_FILES});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes,
        entries: [
          {changed_paths: changes, disposition: 'fixed'},
          {disposition: 'fixed', finding_class: 'defect/review#2'},
        ],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', [
        finding(),
        finding({file: 'src/c.ts', id: 'review#2'}),
      ])
    ).resolves.toMatchObject({isCommitted: true});
  });

  test('every path a failed red fix touched is reverted, a non-ASCII one included', async () => {
    const touched = ['src/new.ts', 'src/café.ts'];
    const world = newWorld({
      headFiles: HEAD_FILES,
      securityRuns: [1, 1],
      writerDelta: touched,
    });
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [{behavior: 'only owners read', kind: 'access'}],
      }),
      writer(world, effects, {file: 'src/x.test.ts', status: 'written'}),
      fixer(world, effects, {changes: ['src/a.ts', ...touched]}),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', [
        finding({severity: 'Critical'}),
      ])
    ).resolves.toMatchObject({isCommitted: true});
    expect(world.gone).toEqual(expect.arrayContaining(touched));
  });

  test('a red fix whose edits cannot be listed commits nothing', async () => {
    const world = newWorld({
      diffTreeExit: 128,
      headFiles: HEAD_FILES,
      securityRuns: [1, 1],
    });
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [{behavior: 'only owners read', kind: 'access'}],
      }),
      writer(world, effects, {file: 'src/x.test.ts', status: 'written'}),
      fixer(world, effects, {changes: ['src/a.ts', 'src/new.ts']}),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', [
        finding({severity: 'Critical'}),
      ])
    ).resolves.toMatchObject({isCommitted: false});
    expect(commits(world)).toEqual([]);
  });

  test('a removed file that a later repair creates again is committed', async () => {
    const world = newWorld({
      gate: {lint: [1]},
      headFiles: HEAD_FILES,
      securityRuns: [1, 1],
      writerDelta: ['src/new.ts'],
    });
    const effects = worldEffects(world);
    const repair = fixer(world, effects, {changes: ['src/a.ts', 'src/new.ts']});
    const {call} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [{behavior: 'only owners read', kind: 'access'}],
      }),
      writer(world, effects, {file: 'src/x.test.ts', status: 'written'}),
      fixer(world, effects, {changes: ['src/a.ts', 'src/new.ts']}),
      (spec) => {
        effects.files.set('/tree/src/new.ts', 'export const again = 1;\n');

        return repair(spec);
      },
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', [
        finding({
          direction: 'add src/new.ts',
          severity: 'Critical',
        }),
      ])
    ).resolves.toMatchObject({isCommitted: true});
    expect(world.gone).toContain('src/new.ts');
    // The commit empties the world's index, so read what `git add` was given.
    expect(
      effects.runs.find(({args}) => args.includes('add') && args.includes('--'))
        ?.args
    ).toContain('src/new.ts');
  });

  test('a final-gate repair may change a caller of a file the pull request changes', async () => {
    const {run} = await fixWith(['src/b.ts'], {
      target: finding({file: '', source: 'final-gate'}),
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test("a final-gate repair may change a file the run's own fix committed", async () => {
    const world = newWorld({
      fixChanged: ['src/c.ts'],
      headFiles: HEAD_FILES,
    });
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {changes: ['src/c.ts']}),
    ]);
    const context = flowContext(effects, call);

    context.state.fixes.push({
      after: 'c1',
      before: 'c0',
      isCommitted: true,
      label: 'review',
      outcome: 'committed',
      round: 1,
    });

    await expect(
      runFix(context, 'final-gate', [finding({file: '', source: 'final-gate'})])
    ).resolves.toMatchObject({isCommitted: true});
  });

  test('a listing that fails after the first read abandons, not parks', async () => {
    const world = newWorld({headFiles: HEAD_FILES});
    const effects = worldEffects(world);
    const {run} = effects;
    let listings = 0;

    effects.run = (command, args, options) => {
      if (args.includes('log') && args.includes('-z')) listings += 1;

      return listings > 1 && args.includes('log') ?
          {exitCode: 128, stderr: 'refused', stdout: ''}
        : run(command, args, options);
    };
    const {call} = scriptedCalls([
      fixer(world, effects, {changes: ['src/b.ts']}),
    ]);
    const target = finding({file: '', source: 'final-gate'});

    await expect(
      runFix(flowContext(effects, call), 'final-gate', [target])
    ).resolves.toMatchObject({isCommitted: false});
    expect(target.outcome).not.toBe('scope-exceeded');
  });

  test('a final-gate repair of an unrelated file parks', async () => {
    const {run} = await fixWith(['src/c.ts'], {
      target: finding({file: '', source: 'final-gate'}),
    });
    const stop = await park(run);

    expect(stop.message).toContain('scope budget');
  });
});

describe('what spends no budget, and what cannot be charged', () => {
  test('a declared path the tree no longer differs on spends none', async () => {
    const {run} = await fixWith(['src/a.ts'], {
      entries: [
        {changed_paths: ['src/a.ts', 'src/c.ts'], disposition: 'fixed'},
      ],
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test('a renamed local name opens no other file', async () => {
    const world = newWorld({
      headFiles: {
        ...HEAD_FILES,
        'src/a.ts': 'const oldName = 1;\n',
      },
    });
    const {run} = await fixWith(['src/a.ts', 'src/d.ts'], {
      entries: [
        {
          changed_paths: ['src/a.ts', 'src/d.ts'],
          disposition: 'fixed',
          renamed: [{from: 'oldName', to: 'newName'}],
        },
      ],
      world,
    });

    const stop = await park(run);

    expect(stop.message).toContain('changed src/d.ts');
  });

  test('a rename is read from the tracked spelling of the file', async () => {
    const {run} = await fixWith(['src/a.ts', 'src/d.ts'], {
      entries: [
        {
          changed_paths: ['src/a.ts', 'src/d.ts'],
          disposition: 'fixed',
          renamed: [{from: 'oldName', to: 'newName'}],
        },
      ],
      target: finding({file: 'Src/A.ts', trackedFile: 'src/a.ts'}),
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test('a new file the finding names by absolute path commits', async () => {
    const {run} = await fixWith(['src/a.ts', 'src/split.ts'], {
      target: finding({direction: 'move the parser into /tree/src/split.ts'}),
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test.each([
    ['a file the pull request changes', 'src/a.ts', true],
    ['an unrelated file', 'src/c.ts', false],
  ])(
    'a review finding that names no file, fixed in %s',
    async (_kind, file, isCommitted) => {
      const {run} = await fixWith([file], {target: finding({file: ''})});
      const result = await run.catch((error: unknown) => error);

      expect(result instanceof AuditStop).toBe(!isCommitted);
    }
  );

  test('a tree git cannot list commits nothing', async () => {
    const world = newWorld({headDiffExit: 128, headFiles: HEAD_FILES});
    const {context, run} = await fixWith(['src/a.ts', 'src/c.ts'], {world});

    await expect(run).resolves.toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain('could not list');
  });

  test('a rename whose file git cannot read abandons the fix, not parks it', async () => {
    const world = newWorld({headFiles: HEAD_FILES, unreadable: ['src/a.ts']});
    const {context, run, target} = await fixWith(['src/a.ts', 'src/d.ts'], {
      entries: [
        {
          changed_paths: ['src/a.ts', 'src/d.ts'],
          disposition: 'fixed',
          renamed: [{from: 'oldName', to: 'newName'}],
        },
      ],
      world,
    });

    await expect(run).resolves.toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain('could not read');
    expect(target.outcome).not.toBe('scope-exceeded');
  });

  test('a path no finding claims parks with every finding scope-exceeded', async () => {
    const targets = [finding(), finding({file: 'src/b.ts', id: 'review#2'})];
    const world = newWorld({headFiles: HEAD_FILES});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/c.ts'],
        entries: [{changed_paths: ['src/a.ts'], disposition: 'fixed'}],
      }),
    ]);
    const stop = await park(
      runFix(flowContext(effects, call), 'round-1', targets)
    );

    expect(stop.message).toContain('no finding claims the change');
    expect(targets.map((target) => target.outcome)).toEqual([
      'scope-exceeded',
      'scope-exceeded',
    ]);
  });
});

describe('the sibling record', () => {
  test('a defect two findings report is recorded for each, whatever else names the file', async () => {
    const world = newWorld({headFiles: HEAD_FILES});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/b.ts'],
        entries: [
          {
            changed_paths: ['src/a.ts'],
            disposition: 'fixed',
            siblings: ['src/c.ts'],
          },
          {
            changed_paths: ['src/b.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
            siblings: ['src/c.ts'],
          },
        ],
      }),
    ]);
    const context = flowContext(effects, call);

    context.state.findings.push(
      finding({file: 'src/c.ts', id: 'review#9', outcome: 'refuted'})
    );
    await runFix(context, 'round-1', [
      finding(),
      finding({file: 'src/b.ts', id: 'review#2'}),
    ]);

    expect(
      context.state.findings.filter((entry) => entry.source === 'sibling')
    ).toHaveLength(2);
  });

  test.each([
    ['the pull request changes', ['src/a.ts', 'src/c.ts'], 'open'],
    ['only an audit commit changed', ['src/a.ts'], 'recorded'],
  ])(
    'a reported sibling in a file %s',
    async (_kind, pullRequestChanged, outcome) => {
      const world = newWorld({headFiles: HEAD_FILES, pullRequestChanged});
      const {context, run} = await fixWith(['src/a.ts'], {
        entries: [
          {
            changed_paths: ['src/a.ts'],
            disposition: 'fixed',
            siblings: ['src/c.ts'],
          },
        ],
        world,
      });

      await run;

      expect(context.state.findings).toEqual([
        expect.objectContaining({file: 'src/c.ts', outcome}),
      ]);
    }
  );

  test('a sibling reported for a joined finding is marked joined too', async () => {
    const {context, run} = await fixWith(['src/a.ts'], {
      entries: [
        {
          changed_paths: ['src/a.ts'],
          disposition: 'fixed',
          siblings: ['src/c.ts'],
        },
      ],
      target: finding({isJoined: true}),
    });

    await run;

    expect(context.state.findings).toEqual([
      expect.objectContaining({file: 'src/c.ts', isJoined: true}),
    ]);
  });

  test('a fix that edits a sibling it lists commits nothing', async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pullRequestChanged: ['src/a.ts'],
    });
    const {context, run} = await fixWith(['src/a.ts', 'src/b.ts'], {
      entries: [
        {
          changed_paths: ['src/a.ts', 'src/b.ts'],
          disposition: 'fixed',
          siblings: ['src/b.ts'],
        },
      ],
      world,
    });

    await expect(run).resolves.toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain('edited a sibling');
  });

  test("the origin's own file under another spelling is not its sibling", async () => {
    const {context, run} = await fixWith(['src/a.ts'], {
      entries: [
        {
          changed_paths: ['src/a.ts'],
          disposition: 'fixed',
          siblings: ['/tree/src/a.ts', './src/a.ts'],
        },
      ],
    });

    await run;

    expect(context.state.findings).toEqual([]);
  });

  test('a marked sibling in a file only an audit commit changed is recorded', async () => {
    const sibling = finding({file: 'src/c.ts', isSibling: true});
    const quiet = scriptedCalls([]);
    const world = newWorld({
      auditChanged: ['src/a.ts', 'src/c.ts'],
      pullRequestChanged: ['src/a.ts'],
    });

    await runFix(flowContext(worldEffects(world), quiet.call), 'round-1', [
      sibling,
    ]);

    expect(quiet.specs).toHaveLength(0);
    expect(sibling.outcome).toBe('recorded');
  });

  test('a reported sibling is recorded when the fix parks', async () => {
    const {context, run} = await fixWith(['src/a.ts', 'src/c.ts'], {
      entries: [
        {
          changed_paths: ['src/a.ts', 'src/c.ts'],
          disposition: 'fixed',
          siblings: ['src/d.ts'],
        },
      ],
    });

    await park(run);

    expect(context.state.findings).toEqual([
      expect.objectContaining({file: 'src/d.ts', outcome: 'recorded'}),
    ]);
  });

  test.each([
    [
      'a committed fix records it as a Minor of its own',
      ['src/a.ts'],
      [
        expect.objectContaining({
          file: 'src/c.ts',
          outcome: 'recorded',
          severity: 'Minor',
          summary: 'a reference the fix for review#1 left stale',
        }),
      ],
    ],
    ['an abandoned fix records none', ['src/a.ts', 'src/c.ts'], []],
  ])('a stale reference: %s', async (_kind, changes, recorded) => {
    const {context, run} = await fixWith(changes, {
      entries: [
        {
          changed_paths: changes,
          disposition: 'fixed',
          stale_references: ['src/c.ts'],
        },
      ],
    });

    await run.catch(() => {});

    expect(context.state.findings).toEqual(recorded);
  });

  // A carried one comes back from the record marked as a sibling too.
  test.each([
    ['this run', {}],
    ['a carried record', {isSibling: true}],
  ])(
    'a later fix may edit the file of a stale reference from %s',
    async (_from, marks) => {
      const world = newWorld({headFiles: HEAD_FILES});
      const effects = worldEffects(world);
      const {call} = scriptedCalls([
        fixer(world, effects, {changes: ['src/a.ts', 'src/b.ts']}),
      ]);
      const later = flowContext(effects, call);

      later.state.findings = [
        finding({
          file: 'src/b.ts',
          id: 'sibling#1',
          outcome: 'recorded',
          source: 'sibling',
          summary: 'a reference the fix for review#1 left stale',
          ...marks,
        }),
      ];

      await expect(
        runFix(later, 'round-1', [finding()])
      ).resolves.toMatchObject({isCommitted: true});
    }
  );

  test("a marked sibling goes to the fixer when git cannot list the branch's files", async () => {
    const world = newWorld({headFiles: HEAD_FILES});
    const effects = worldEffects(world);
    const {run} = effects;

    // Only the sibling check's listing of the pull request's files fails.
    effects.run = (command, args, options) =>
      args.includes('-z') && args.at(-1) === 'base...head-1' ?
        {exitCode: 128, stderr: 'refused', stdout: ''}
      : run(command, args, options);
    const {call, specs} = scriptedCalls([fixer(world, effects)]);
    const sibling = finding({isSibling: true});

    await runFix(flowContext(effects, call), 'round-1', [sibling]);

    expect(specs).toHaveLength(1);
    expect(sibling.outcome).toBe('fixed');
  });
});

const manifestText = (files: Record<string, string>): string =>
  JSON.stringify({files, generated: 'now', version: '1'});

/** A fix that also rewrites the release manifest to hold `added`. */
const manifestFix = async (
  added: Record<string, string>,
  isMaintainerRepo: boolean,
  unreadable: string[] = []
) => {
  const world = newWorld({
    headFiles: {
      ...HEAD_FILES,
      '.gaia/manifest.json': manifestText({'src/a.ts': 'owned'}),
    },
    unreadable,
  });
  const effects = worldEffects(world);

  effects.files.set(
    '/tree/.gaia/manifest.json',
    manifestText({'src/a.ts': 'owned', ...added})
  );
  effects.files.set('/tree/src/new.ts', 'export const added = 1;\n');
  const {call} = scriptedCalls([
    fixer(world, effects, {changes: ['src/a.ts', '.gaia/manifest.json']}),
  ]);

  return runFix(flowContext(effects, call, {isMaintainerRepo}), 'round-1', [
    finding(),
  ]);
};

describe('the release companions', () => {
  test("a new file's manifest answer commits in the maintainer repo", async () => {
    await expect(
      manifestFix({'src/new.ts': 'owned'}, true)
    ).resolves.toMatchObject({isCommitted: true});
  });

  test.each([
    ['that answer in an adopter repo', {'src/new.ts': 'owned'}, false],
    ['a changed answer', {'src/a.ts': 'shared'}, true],
  ])('a manifest edit parks for %s', async (_kind, added, isMaintainerRepo) => {
    const stop = await park(manifestFix(added, isMaintainerRepo));

    expect(stop.message).toContain('scope budget');
  });

  test('a manifest git cannot read abandons the fix', async () => {
    await expect(
      manifestFix({'src/new.ts': 'owned'}, true, ['.gaia/manifest.json'])
    ).resolves.toMatchObject({
      abandoned: {message: expect.stringContaining('could not read')},
      isCommitted: false,
    });
  });

  test('a CHANGELOG.md the fix creates abandons it', async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      untracked: ['CHANGELOG.md'],
    });
    const {context, run} = await fixWith(['src/a.ts'], {world});

    await expect(run).resolves.toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain('created CHANGELOG.md');
  });
});

describe('the names that put a file in budget', () => {
  test.each([
    [
      'a document naming a module by basename',
      'See `utils.ts`.\n',
      'wiki/a.md',
      'app/lib/utils.ts',
      false,
    ],
    [
      'a page citing a module by its whole path',
      'See `app/lib/utils.ts`.\n',
      'wiki/a.md',
      'app/lib/utils.ts',
      false,
    ],
    [
      'a shell call behind a variable root',
      'node "$ROOT/.gaia/scripts/list.mjs"\n',
      'run.sh',
      '.gaia/scripts/list.mjs',
      true,
    ],
    [
      'a mention behind another folder',
      'see other/notes.md\n',
      'a.md',
      'docs/notes.md',
      false,
    ],
  ])('%s', (_kind, text, importer, target, isNamed) => {
    expect(namesFile(text, importer, target)).toBe(isNamed);
  });

  test.each([
    [
      'an alias import of a folder index',
      "import X from '~/components/document';\n",
      'apps/web/app/routes/a.tsx',
      true,
    ],
    [
      'a relative import of the folder',
      "import X from '..';\n",
      'apps/web/app/components/document/tests/index.test.tsx',
      true,
    ],
    [
      'an import of another index',
      "import X from './index';\n",
      'apps/web/app/components/other/a.tsx',
      false,
    ],
  ])('%s', (_kind, text, importer, isNamed) => {
    expect(
      namesFile(text, importer, 'apps/web/app/components/document/index.tsx')
    ).toBe(isNamed);
  });

  test.each([
    ['apps/web/app/x.test.tsx', false],
    ['test/x.test.ts', true],
  ])('an alias import from %s reaches a root file', (importer, isNamed) => {
    expect(namesFile("import 'test/setup';\n", importer, 'test/setup.ts')).toBe(
      isNamed
    );
  });

  test('a rename to a longer name counts the old one as gone', () => {
    expect(hasWord('parseStrict()', 'parse')).toBe(false);
  });
});

describe('the CHANGELOG companion', () => {
  const changelog = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '- an entry the fix made false',
    '',
    '## [2.3.0]',
    '',
    '- a released entry',
    '',
  ].join('\n');

  // The fix's CHANGELOG.md hunk: line 5 is under Unreleased, line 9 is not.
  const changelogFix = async (hunks: string) =>
    fixWith(['src/a.ts', 'CHANGELOG.md'], {
      world: newWorld({
        headFiles: {...HEAD_FILES, 'CHANGELOG.md': changelog},
        hunks,
      }),
    });

  test('a failed change listing refuses the CHANGELOG.md check', () => {
    const effects = worldEffects(newWorld({headDiffExit: 1}));
    const {call} = scriptedCalls([]);

    expect(changelogScopeCheck(flowContext(effects, call))?.message).toContain(
      'could not list'
    );
  });

  test('an edit inside ## [Unreleased] commits', async () => {
    const {run} = await changelogFix('@@ -5 +5 @@\n');

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test('a new Unreleased entry abandons the fix', async () => {
    const {context, run} = await changelogFix(
      '@@ -5,0 +6,3 @@\n+\n+- a new entry\n+\n'
    );

    await expect(run).resolves.toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain('added an entry');
  });

  test('an entry removed in one hunk does not pay for one added in another', async () => {
    const {run} = await changelogFix(
      '@@ -5 +4,0 @@\n-- an entry the fix made false\n@@ -6,0 +6 @@\n+- an unrelated entry\n'
    );

    await expect(run).resolves.toMatchObject({
      abandoned: {message: expect.stringContaining('added entry')},
      isCommitted: false,
    });
  });

  test('a rewording that wraps onto a second line commits', async () => {
    const {run} = await changelogFix(
      '@@ -5 +5,2 @@\n-- an entry the fix made false\n+- an entry, reworded\n+  and wrapped\n'
    );

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  // Line 7 is the first released heading, so this lands under it.
  test('a line inserted after the section abandons the fix', async () => {
    const {run} = await changelogFix('@@ -7,0 +8 @@\n+  more\n');

    await expect(run).resolves.toMatchObject({
      abandoned: {message: expect.stringContaining('Unreleased')},
      isCommitted: false,
    });
  });

  test('an edit to a released section abandons the fix', async () => {
    const {context, run} = await changelogFix('@@ -9 +9 @@\n');

    await expect(run).resolves.toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain('Unreleased');
  });
});

const fixerPrompt = async (isMaintainerRepo: boolean): Promise<string> => {
  const world = newWorld();
  const effects = worldEffects(world);
  const {call, specs} = scriptedCalls([fixer(world, effects)]);

  await runFix(flowContext(effects, call, {isMaintainerRepo}), 'round-1', [
    finding(),
  ]);

  return specs[0]?.prompt ?? '';
};

describe('the release-manifest line', () => {
  test('the maintainer repo tells the fixer where its manifest answer comes from', async () => {
    await expect(fixerPrompt(true)).resolves.toContain(
      "the gate's `release-manifest` step checks for it"
    );
  });

  test('a prompt folder that cannot be listed abandons the fix before the fixer', async () => {
    const effects = worldEffects(newWorld());
    const {run} = effects;

    effects.run = (command, args, options) =>
      command === 'ls' && args.at(-1)?.endsWith('/prompts') === true ?
        {exitCode: 2, stderr: 'no such directory', stdout: ''}
      : run(command, args, options);
    const {call, specs} = scriptedCalls([]);
    const context = flowContext(effects, call, {isMaintainerRepo: true});

    await expect(
      runFix(context, 'round-1', [finding()])
    ).resolves.toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain('could not be listed');
    expect(specs).toHaveLength(0);
  });

  test('an adopter repo gets no manifest line', async () => {
    await expect(fixerPrompt(false)).resolves.not.toContain('release manifest');
  });
});
