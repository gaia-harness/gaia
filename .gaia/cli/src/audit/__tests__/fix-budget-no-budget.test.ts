import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {fixWith, HEAD_FILES, park} from './fix-budget-harness.js';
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
