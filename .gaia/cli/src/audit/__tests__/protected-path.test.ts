import {afterAll, describe, expect, test, vi} from 'vitest';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {
  isProtectedPath,
  protectedPathStatus,
  protectedPathStatuses,
} from '../fix-commit.js';
import {materializeMachinery} from '../machinery.js';
import {fakeEffects, protectionAnswer} from './fake-effects.js';
import {flowContext} from './fix-world.js';

// Copying the machinery and sourcing its library each start several processes.
vi.setConfig({testTimeout: 30_000});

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

const scratchFolders: string[] = [];

afterAll(() => {
  for (const folder of scratchFolders) {
    rmSync(folder, {force: true, recursive: true});
  }
});

// The copy a real audit reads: materialized from the repository's own commit,
// so it holds only what `materializeMachinery` copies.
const materializedMachinery = (): string => {
  const auditFolder = mkdtempSync(path.join(os.tmpdir(), 'protected-path-'));

  scratchFolders.push(auditFolder);

  const result = materializeMachinery(realEffects, {
    auditFolder,
    base: 'HEAD',
    root: REPOSITORY_ROOT,
  });

  if (!result.ok) throw new Error(result.message);

  return result.machineryRoot;
};

describe('isProtectedPath', () => {
  // The protected set cannot be read without jq, and the next test would
  // report a missing one only as "unprotected"; this test names the cause.
  test('jq is installed, which the protected set needs', () => {
    expect(spawnSync('jq', ['--version']).status).toBe(0);
  });

  test('confirms a hook under the protected set from the machinery copy', () => {
    const context = contextWithMachinery(materializedMachinery());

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
    expect(
      (context.effects as ReturnType<typeof fakeEffects>).files.get(
        `${context.auditFolder}/events.jsonl`
      )
    ).toContain('"kind":"protected-major-challenge-skipped"');
  });

  test('an unreadable protected set is unknown, which a caller can fail closed on', () => {
    const context = contextWithMachinery('/nonexistent-machinery');

    expect(protectedPathStatus(context, '.claude/hooks/autonomy-gate.sh')).toBe(
      'unknown'
    );
    expect(protectedPathStatus(context, '')).toBe('not-protected');
  });
});

describe('protectedPathStatuses', () => {
  test('several paths, one with a space and one with a newline, are read by one bash', () => {
    const context = contextWithMachinery(materializedMachinery());
    const {runs} = context.effects as ReturnType<typeof fakeEffects>;
    const hook = '.claude/hooks/autonomy-gate.sh';
    const spaced = 'src/a file.ts';
    const split = `src/new\n${hook}`;

    expect([
      ...protectedPathStatuses(context, [spaced, hook, split], {
        alsoRoot: REPOSITORY_ROOT,
      }),
    ]).toEqual([
      [spaced, 'not-protected'],
      [hook, 'protected'],
      [split, 'not-protected'],
    ]);
    expect(runs.map(({command}) => command)).toEqual(['bash']);
  });

  test.each([
    ['the answer leaves the path out', 0],
    ['the read failed after it answered', 124],
  ])('a path is unknown when %s', (_kind, exitCode) => {
    const effects = fakeEffects({
      onRun: ({args}) => ({
        ...protectionAnswer(exitCode === 0 ? args.slice(0, -1) : args, []),
        exitCode,
      }),
    });
    const context = flowContext(effects, async () => {
      throw new Error('no model call');
    });

    expect(
      protectedPathStatuses(context, ['src/a.ts', 'src/b.ts']).get('src/b.ts')
    ).toBe('unknown');
  });
});
