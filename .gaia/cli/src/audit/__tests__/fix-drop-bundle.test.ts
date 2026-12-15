import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {BUNDLE, second, treeWorld} from './fix-drop-world.js';
import {finding, fixer, flowContext, scriptedCalls} from './fix-world.js';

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
});
