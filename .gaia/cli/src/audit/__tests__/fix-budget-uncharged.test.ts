import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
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
