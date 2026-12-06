import {describe, expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import {
  machineryArchivePathspecs,
  materializeMachinery,
  trustedMachineryPaths,
} from '../machinery.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');

const protectedRootGlobs = (): string[] =>
  (
    JSON.parse(
      readFileSync(
        path.join(REPOSITORY_ROOT, '.gaia/autonomy-protected-paths.json'),
        'utf8'
      )
    ) as {root: string[]}
  ).root;

// A folder is protected when a file inside it is.
const probePath = (trusted: string): string =>
  statSync(path.join(REPOSITORY_ROOT, trusted)).isDirectory() ?
    `${trusted}/probe.md`
  : trusted;

// The autonomy gate's own matcher decides, so this test cannot drift from it.
const isProtected = (probe: string, globs: readonly string[]): boolean => {
  try {
    execFileSync(
      'bash',
      [
        '-c',
        '. "$1" && autonomy_protected_match "$2" "$3"',
        'protected-match',
        path.join(REPOSITORY_ROOT, '.gaia/scripts/autonomy-lib.sh'),
        probe,
        globs.join('\n'),
      ],
      {stdio: 'ignore'}
    );

    return true;
  } catch {
    return false;
  }
};

describe('the trusted machinery set', () => {
  test('every trusted path exists in this checkout', () => {
    expect(trustedMachineryPaths.length).toBeGreaterThan(0);

    expect(
      trustedMachineryPaths.filter(
        (trusted) => !existsSync(path.join(REPOSITORY_ROOT, trusted))
      )
    ).toEqual([]);
  });

  test.each([...trustedMachineryPaths])(
    '%s is in the autonomy protected set',
    (trusted) => {
      expect(isProtected(probePath(trusted), protectedRootGlobs())).toBe(true);
    }
  );

  test('the matcher refuses a path outside the protected set', () => {
    expect(isProtected('apps/web/app/root.tsx', protectedRootGlobs())).toBe(
      false
    );
  });

  test('the copy takes each trusted folder whole and .gaia top-level files', () => {
    expect(machineryArchivePathspecs()).toEqual([
      '.gaia/audit',
      '.gaia/scripts',
      '.claude/hooks',
      ':(glob).gaia/*',
    ]);
  });
});

describe('materializeMachinery', () => {
  const input = {
    auditFolder: '/run/audit/t',
    base: 'b'.repeat(40),
    root: '/tree',
  };

  test('refuses, naming the path, when one is missing at the merge base', () => {
    const effects = fakeEffects({
      onRun: (call) =>
        call.args.at(-1)?.endsWith(':.gaia/audit/checklists') ?
          fail('', 128)
        : undefined,
    });
    const result = materializeMachinery(effects, input);

    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.message).toMatch(
      /^\.gaia\/audit\/checklists is missing at the merge base b{9}/
    );
    expect(
      effects.runs.some((call) => call.args.join(' ').includes('archive'))
    ).toBe(false);
  });

  test('archives the base, never the working tree, into the audit folder', () => {
    const effects = fakeEffects({onRun: () => ok()});
    const result = materializeMachinery(effects, input);
    const archive = effects.runs.find((call) =>
      call.args.join(' ').includes('archive')
    );

    expect(result).toEqual({machineryRoot: '/run/audit/t/machinery', ok: true});
    expect(archive?.args.slice(3, 6)).toEqual([
      '/tree',
      input.base,
      '/run/audit/t/machinery',
    ]);
  });

  test('refuses when the copy fails', () => {
    const effects = fakeEffects({
      onRun: (call) =>
        call.args.join(' ').includes('archive') ? fail('tar: boom') : undefined,
    });

    expect(materializeMachinery(effects, input)).toEqual({
      message: 'cannot copy the audit machinery from the merge base: tar: boom',
      ok: false,
    });
  });
});
