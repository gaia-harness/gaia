import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {second, treeWorld} from './fix-drop-world.js';
import {finding, fixer, flowContext, scriptedCalls} from './fix-world.js';

describe('a drop and the entries of the findings it keeps', () => {
  test('keeps a cannot_fix entry that lists a path the drop puts back, so its ruling is applied', async () => {
    const {effects, world} = treeWorld();
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/d.ts', 'src/c.ts'],
        entries: [
          {
            changed_paths: ['src/d.ts'],
            disposition: 'cannot_fix',
            reason: 'needs a redesign',
          },
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);

    await runFix(flowContext(effects, call), 'round-1', targets);

    const notes = targets[0]?.notes.join(' ') ?? '';

    expect(notes).toContain('cannot_fix: needs a redesign');
    expect(notes).not.toContain('left open to be retried');
    expect(targets[0]?.outcome).toBe('open');
    expect(targets[1]?.outcome).toBe('scope-exceeded');
  });
});
