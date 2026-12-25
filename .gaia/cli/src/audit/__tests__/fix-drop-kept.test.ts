import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {RAN_AGAIN, second, stopsAtRerun, treeWorld} from './fix-drop-world.js';
import {
  commits,
  finding,
  fixer,
  flowContext,
  scriptedCalls,
} from './fix-world.js';

describe("a drop's strays and the kept findings beside it", () => {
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

  test('keeps a disputed entry that lists a path the drop puts back, so its dispute is settled', async () => {
    const {effects, world} = treeWorld();
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/d.ts', 'src/c.ts'],
        entries: [
          {
            changed_paths: ['src/d.ts'],
            disposition: 'disputed',
            reason: 'not a defect',
          },
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
      // The dispute call: reached only when the drop keeps the finding.
      () => ({result: 'BRIEF-CONTRADICTS: "Q1: allow it"'}),
    ]);

    await runFix(flowContext(effects, call), 'round-1', targets);

    const notes = targets[0]?.notes.join(' ') ?? '';

    expect(notes).toContain('dispute: not a defect');
    expect(notes).not.toContain('its fix was dropped');
    expect(targets[1]?.outcome).toBe('scope-exceeded');
  });

  test('separates a drop that puts back a path a kept dispute covers, and still settles the dispute', async () => {
    const {effects, world} = treeWorld();
    const disputed = finding({file: 'src/d.ts', id: 'review#3'});
    const targets = [finding(), second(), disputed];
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
          {
            changed_paths: ['src/d.ts'],
            disposition: 'disputed',
            finding_class: 'defect/review#3',
            reason: 'not a defect',
          },
        ],
      }),
      () => ({result: 'BRIEF-CONTRADICTS: "Q1: allow it"'}),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets.map((target) => target.outcome)).toEqual([
      'fixed',
      'scope-exceeded',
      expect.not.stringMatching(/^fixed$/),
    ]);
    expect(disputed.notes.join(' ')).toContain('dispute: not a defect');
  });

  test('abandons the round when a path no entry lists sits only in the budget of a kept dispute', async () => {
    const {effects, world} = treeWorld();
    const disputed = finding({file: 'src/e.ts', id: 'review#3'});
    const targets = [finding(), second(), disputed];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts', 'src/e.ts'],
        declared: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
          {
            changed_paths: [],
            disposition: 'disputed',
            finding_class: 'defect/review#3',
            reason: 'not a defect',
          },
        ],
      }),
      stopsAtRerun,
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toThrow(RAN_AGAIN);
    expect(commits(world)).toHaveLength(0);
  });

  test('abandons the round when a gate repair remakes a stray file the drop took out', async () => {
    const {effects, world} = treeWorld({gate: {unit: [1]}});
    const targets = [finding(), second()];
    const kept = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
    const dropped = {
      changed_paths: ['src/d.ts', 'src/c.ts'],
      disposition: 'fixed',
      finding_class: 'defect/review#2',
    };
    const overrun = fixer(world, effects, {
      changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
      entries: [kept, dropped],
    });
    const repair = fixer(world, effects, {
      changes: ['src/a.ts'],
      declared: ['src/a.ts', 'src/d-helper.ts'],
      entries: [kept, dropped],
    });
    // Set once the context exists: the remade file is read from its root.
    let root = '';
    const {call} = scriptedCalls([
      (spec) => {
        world.untracked.push('src/d-helper.ts');

        return overrun(spec);
      },
      (spec) => {
        world.untracked.push('src/d-helper.ts');
        effects.files.set(`${root}/src/d-helper.ts`, 'remade');

        return repair(spec);
      },
      stopsAtRerun,
    ]);
    const context = flowContext(effects, call);

    root = context.root;

    await expect(runFix(context, 'round-1', targets)).rejects.toThrow(
      RAN_AGAIN
    );
    expect(world.gone).toContain('src/d-helper.ts');
    expect(commits(world)).toHaveLength(0);
  });

  test('commits the kept fix when a gate step makes again a stray file no result declares', async () => {
    const {effects, world} = treeWorld({gate: {unit: [1]}});
    const targets = [finding(), second()];
    const kept = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
    const dropped = {
      changed_paths: ['src/d.ts', 'src/c.ts'],
      disposition: 'fixed',
      finding_class: 'defect/review#2',
    };
    const overrun = fixer(world, effects, {
      changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
      entries: [kept, dropped],
    });
    const repair = fixer(world, effects, {
      changes: ['src/a.ts'],
      entries: [kept, dropped],
    });
    const {run} = effects;
    const staged: string[] = [];

    effects.run = (command, args, options) => {
      // The fix gate's intent-to-add marks stage nothing the commit holds.
      if (
        command === 'git' &&
        args.includes('add') &&
        !args.includes('--intent-to-add')
      ) {
        staged.push(...args);
      }

      return run(command, args, options);
    };
    const {call} = scriptedCalls([
      (spec) => {
        world.untracked.push('src/d-helper.ts');

        return overrun(spec);
      },
      (spec) => {
        world.untracked.push('src/d-helper.ts');

        return repair(spec);
      },
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(commits(world)).toHaveLength(1);
    expect(staged).toContain('src/a.ts');
    expect(staged).not.toContain('src/d-helper.ts');
  });

  test('abandons the round when a path going back sits in the budget of a kept finding with no entry', async () => {
    const {effects, world} = treeWorld();
    const unanswered = finding({file: 'src/d.ts', id: 'review#3'});
    const targets = [finding(), second(), unanswered];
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
      stopsAtRerun,
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toThrow(RAN_AGAIN);
    expect(commits(world)).toHaveLength(0);
  });
});
