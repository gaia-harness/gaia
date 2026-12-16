import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {BUNDLE, second, treeWorld} from './fix-drop-world.js';
import {
  finding,
  fixer,
  flowContext,
  ranGateSteps,
  scriptedCalls,
} from './fix-world.js';

describe('a dropped fix and the CLI bundles', () => {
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

  test('leaves a bundle a kept source shares with the dropped source to the gate rebuild', async () => {
    const {effects, restored, world} = treeWorld({
      generated: {[BUNDLE]: 'set'},
    });
    const {files} = effects;
    const watched = ['.gaia/cli/src/y.ts', 'src/d.ts', '.gaia/cli/src/x.ts'];
    // What the tree holds each time the gate runs the bundle rebuild.
    const builtFrom: Record<string, string | undefined>[] = [];
    const {run} = effects;

    effects.run = (command, args, options) => {
      const result = run(command, args, options);

      if (
        ranGateSteps(world).filter((name) => name === 'cli-bundle').length >
        builtFrom.length
      ) {
        builtFrom.push(
          Object.fromEntries(
            watched.map((file) => [file, files.get(`/tree/${file}`)])
          )
        );
      }

      return result;
    };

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
    const edit = fixer(world, effects, {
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
    });
    const {call} = scriptedCalls([
      (spec) => {
        const result = edit(spec);

        for (const file of watched) {
          files.set(`/tree/${file}`, `edited ${file}\n`);
        }

        return result;
      },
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
    // The gate rebuilds it from the kept source before any step runs it.
    expect(restored).not.toContain(BUNDLE);
    // The rebuild sees the kept source edited and the dropped sources at HEAD.
    expect(builtFrom).toEqual([
      {
        '.gaia/cli/src/x.ts': 'export const ten = 10;\n',
        '.gaia/cli/src/y.ts': 'edited .gaia/cli/src/y.ts\n',
        'src/d.ts': 'export const four = 4;\n',
      },
    ]);
    expect(ranGateSteps(world).slice(0, 2)).toEqual([
      'cli-bundle',
      'value-sets',
    ]);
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

  test('keeps a bundle the gate rebuilt from an in-budget change to the CLI config', async () => {
    const {effects, world} = treeWorld({generated: {[BUNDLE]: 'set'}});
    const targets = [finding({file: '.gaia/cli/tsconfig.json'})];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['.gaia/cli/tsconfig.json', BUNDLE],
        entries: [
          {changed_paths: ['.gaia/cli/tsconfig.json'], disposition: 'fixed'},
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
    expect(targets[0]?.outcome).toBe('fixed');
  });
});
