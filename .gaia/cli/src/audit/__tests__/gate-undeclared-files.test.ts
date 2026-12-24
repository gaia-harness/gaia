import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {MANIFEST} from '../fix-companions.js';
import {fail, ok} from './fake-effects.js';
import {
  answersManifest,
  committedFiles,
  fixRound,
  writeResult,
} from './fix-round-repo.js';
import type {ScriptedCall} from './fix-world.js';
import {REAL_CLI_TIMEOUT_MILLISECONDS, write} from './gate-manifest-repo.js';

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'gate-undeclared-files-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const FIXED = 'app/a.ts';
const HELPER = 'app/a-helper.ts';

// A fix of `FIXED` that imports a new helper its result does not name.
const leavesHelperOut =
  (root: string): ScriptedCall =>
  (spec) => {
    write(root, HELPER, 'export const help = 1;\n');
    write(root, FIXED, "export {help} from './a-helper.js';\n");
    writeResult(spec.prompt, [FIXED]);

    return undefined;
  };

describe(
  'an untracked file the fixer did not declare',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test('fails the gate by name, and commits with the fix once a repair declares it', async () => {
      const {before, gateLog, outcome, root} = await fixRound(scratch, HELPER, {
        steps: (repositoryRoot) => [
          // The finding is on the new file, so its scope budget holds it.
          (spec) => {
            write(repositoryRoot, HELPER, 'export const help = 1;\n');
            writeResult(spec.prompt, []);

            return undefined;
          },
          (spec) => {
            writeResult(spec.prompt, [HELPER]);

            return undefined;
          },
          answersManifest(repositoryRoot, HELPER, [HELPER]),
        ],
      });

      expect(gateLog(1)).toContain(`would leave out:\n  ${HELPER}\n`);
      expect(outcome.isCommitted).toBe(true);
      expect(
        committedFiles(root, before).toSorted((a, b) => a.localeCompare(b))
      ).toEqual([MANIFEST, HELPER]);
    });

    test('lets the fix commit once a repair deletes it', async () => {
      const {before, outcome, root} = await fixRound(scratch, FIXED, {
        steps: (repositoryRoot) => [
          leavesHelperOut(repositoryRoot),
          (spec) => {
            rmSync(path.join(repositoryRoot, HELPER));
            write(repositoryRoot, FIXED, 'export const help = 1;\n');
            writeResult(spec.prompt, [FIXED]);

            return undefined;
          },
        ],
      });

      expect(outcome.isCommitted).toBe(true);
      expect(committedFiles(root, before)).toEqual([FIXED]);
    });

    test("a check's own untracked output does not fail the gate's next run", async () => {
      const {before, outcome, root} = await fixRound(scratch, FIXED, {
        harness: (repositoryRoot) => {
          const output = path.join(repositoryRoot, 'upload/out.txt');

          if (existsSync(output)) return ok();

          write(repositoryRoot, 'upload/out.txt', 'written by a check\n');

          return fail('a failing check');
        },
        steps: (repositoryRoot) => [
          (spec) => {
            write(repositoryRoot, FIXED, 'export const help = 1;\n');
            writeResult(spec.prompt, [FIXED]);

            return undefined;
          },
          (spec) => {
            write(repositoryRoot, FIXED, 'export const help = 2;\n');
            writeResult(spec.prompt, [FIXED]);

            return undefined;
          },
        ],
      });

      expect(outcome.isCommitted).toBe(true);
      expect(committedFiles(root, before)).toEqual([FIXED]);
    });

    test('abandons the fix when the repair leaves it undeclared, so no commit imports a missing file', async () => {
      const {outcome, root} = await fixRound(scratch, FIXED, {
        steps: (repositoryRoot) => [
          leavesHelperOut(repositoryRoot),
          leavesHelperOut(repositoryRoot),
        ],
      });

      expect(outcome.abandoned?.message).toBe(
        'gate failed at undeclared-files'
      );
      expect(outcome.isCommitted).toBe(false);
      expect(existsSync(path.join(root, HELPER))).toBe(false);
    });
  }
);
