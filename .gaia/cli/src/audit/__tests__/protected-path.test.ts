import {describe, expect, test} from 'vitest';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {isProtectedPath} from '../fix-commit.js';
import {fakeEffects} from './fake-effects.js';
import {flowContext} from './fix-world.js';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');

const contextWithMachinery = (
  machineryRoot: string
): ReturnType<typeof flowContext> => {
  const effects = fakeEffects({
    onRun: (call) => realEffects.run(call.command, call.args, call.options),
  });

  return flowContext(
    effects,
    async () => {
      throw new Error('no model call');
    },
    {machineryRoot, root: REPOSITORY_ROOT}
  );
};

const hasJq = spawnSync('jq', ['--version']).status === 0;

describe('isProtectedPath', () => {
  // Without jq the protected set cannot be read and every path reads
  // unprotected, which says nothing about the code under test.
  test.skipIf(!hasJq)('confirms a hook under the protected set', () => {
    const context = contextWithMachinery(REPOSITORY_ROOT);

    expect(isProtectedPath(context, '.claude/hooks/autonomy-gate.sh')).toBe(
      true
    );
  });

  test('a library that fails to load reads as unprotected, with a trace', () => {
    const context = contextWithMachinery('/nonexistent-machinery');

    expect(isProtectedPath(context, '.claude/hooks/autonomy-gate.sh')).toBe(
      false
    );
    expect(
      (context.effects as ReturnType<typeof fakeEffects>).files.get(
        `${context.auditFolder}/events.jsonl`
      )
    ).toContain('"kind":"protected-set-unread"');
  });
});
