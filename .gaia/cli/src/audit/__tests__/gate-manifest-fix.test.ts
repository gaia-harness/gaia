import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {MANIFEST} from '../fix-companions.js';
import {MANIFEST_STEP_NAME} from '../gate-manifest.js';
import {
  answersManifest,
  committedFiles,
  fixRound,
  writeResult,
} from './fix-round-repo.js';
import {
  PROCESS_TIMEOUT_MILLISECONDS,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  write,
} from './gate-manifest-repo.js';

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'gate-manifest-fix-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const manifestCheck = (root: string): string =>
  execFileSync(
    'node',
    ['.gaia/cli/gaia-maintainer', 'release', 'manifest', '--check'],
    {cwd: root, encoding: 'utf8', timeout: PROCESS_TIMEOUT_MILLISECONDS}
  );

describe(
  'a fix through runFix, with the real CLI and git',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test('a fix that adds a shipped file is repaired at the gate and commits within its budget', async () => {
      const {before, gateLog, outcome, root, target} = await fixRound(
        scratch,
        'app/new.ts',
        {
          steps: (repositoryRoot) => [
            (spec) => {
              write(repositoryRoot, 'app/new.ts', 'export {};\n');
              writeResult(spec.prompt, ['app/new.ts']);

              return undefined;
            },
            answersManifest(repositoryRoot, 'app/new.ts', ['app/new.ts']),
          ],
        }
      );

      expect(outcome.abandoned).toBeUndefined();
      expect(outcome.isCommitted).toBe(true);
      expect(target.outcome).toBe('fixed');
      expect(gateLog(1)).toMatch(
        new RegExp(
          String.raw`===== ${MANIFEST_STEP_NAME} exit 1\ndrift the fix made:\n.*app/new\.ts`
        )
      );
      expect(
        committedFiles(root, before).toSorted((a, b) => a.localeCompare(b))
      ).toEqual([MANIFEST, 'app/new.ts']);
      expect(manifestCheck(root)).toContain('clean');
    });

    test('a fix that deletes a shipped file is repaired at the gate and commits within its budget', async () => {
      const {before, gateLog, outcome, root, target} = await fixRound(
        scratch,
        'app/b.ts',
        {
          steps: (repositoryRoot) => [
            (spec) => {
              rmSync(path.join(repositoryRoot, 'app/b.ts'));
              writeResult(spec.prompt, ['app/b.ts']);

              return undefined;
            },
            answersManifest(repositoryRoot, undefined, ['app/b.ts']),
          ],
        }
      );

      expect(outcome.abandoned).toBeUndefined();
      expect(outcome.isCommitted).toBe(true);
      expect(target.outcome).toBe('fixed');
      expect(gateLog(1)).toMatch(
        new RegExp(
          String.raw`===== ${MANIFEST_STEP_NAME} exit 1\ndrift the fix made:\n.*app/b\.ts`
        )
      );
      expect(
        committedFiles(root, before).toSorted((a, b) => a.localeCompare(b))
      ).toEqual([MANIFEST, 'app/b.ts']);
      expect(manifestCheck(root)).toContain('clean');
    });
  }
);
