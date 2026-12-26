import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {fixWith, HEAD_FILES, park} from './fix-budget-harness.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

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
