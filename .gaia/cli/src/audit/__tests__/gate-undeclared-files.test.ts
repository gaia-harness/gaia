import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {MANIFEST} from '../fix-companions.js';
import {runFix} from '../fix.js';
import {undeclaredFilesStep} from '../gate-new-files.js';
import {ok} from './fake-effects.js';
import {
  answersManifest,
  committedFiles,
  fixRound,
  writeResult,
} from './fix-round-repo.js';
import type {ScriptedCall} from './fix-world.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import {
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  write,
} from './gate-manifest-repo.js';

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

    test('fails the gate on an import of a file that was untracked when the audit started', async () => {
      const {before, gateLog, outcome, root} = await fixRound(scratch, FIXED, {
        steps: (repositoryRoot) => {
          // Written before the fix opens, so the audit excludes it.
          write(repositoryRoot, HELPER, 'export const help = 1;\n');

          return [
            (spec) => {
              write(
                repositoryRoot,
                FIXED,
                "export {help} from './a-helper.js';\n"
              );
              writeResult(spec.prompt, [FIXED]);

              return undefined;
            },
            (spec) => {
              write(repositoryRoot, FIXED, 'export const help = 1;\n');
              writeResult(spec.prompt, [FIXED]);

              return undefined;
            },
          ];
        },
      });

      expect(gateLog(1)).toContain(`would leave out:\n  ${HELPER}\n`);
      expect(outcome.isCommitted).toBe(true);
      expect(committedFiles(root, before)).toEqual([FIXED]);
      expect(existsSync(path.join(root, HELPER))).toBe(true);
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

test(
  'passes a declared import in a clone that has no info/exclude file',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    const root = path.join(scratch, 'repo');

    // An empty template leaves the clone without `.git/info/exclude`.
    git(scratch, 'init', '-q', '--template=', root);
    write(root, 'src/a.ts', "export {b} from './b.js';\n");
    write(root, 'src/b.ts', 'export const b = 1;\n');
    git(root, 'add', '-A');
    const step = undeclaredFilesStep(
      {auditFolder: scratch, effects: realEffects, root},
      ['src/a.ts']
    );
    const listed = realEffects.run(step.command, step.args);

    expect(existsSync(path.join(root, '.git/info/exclude'))).toBe(false);
    expect(step.judge?.(listed).isFailing).toBe(false);
  }
);

test('abandons the fix, spending no repair, when git cannot list the untracked files', async () => {
  const world = newWorld();
  const effects = worldEffects(world);
  const {runAsync} = effects;

  effects.runAsync = async (command, args, options) =>
    args.includes('--others') ?
      {exitCode: 124, stderr: '', stdout: ''}
    : runAsync(command, args, options);
  const {call, specs} = scriptedCalls([fixer(world, effects)]);
  const outcome = await runFix(flowContext(effects, call), 'round-1', [
    finding(),
  ]);

  expect(outcome.abandoned?.message).toBe(
    'gate: git could not list the untracked files'
  );
  expect(specs).toHaveLength(1);
  expect(outcome.isCommitted).toBe(false);
});

test('the undeclared-files repair does not count toward the most a fix gets', async () => {
  const world = newWorld({gate: {lint: [1], typecheck: [1]}});
  const effects = worldEffects(world);
  const {runAsync} = effects;
  // The first gate run leaves a file behind, which the second one finds.
  const listings = ['', 'upload/out.txt'];

  effects.runAsync = async (command, args, options) =>
    args.includes('--others') ?
      ok(listings.shift() ?? '')
    : runAsync(command, args, options);
  const {call, specs} = scriptedCalls([
    fixer(world, effects),
    fixer(world, effects),
    fixer(world, effects),
    fixer(world, effects),
  ]);
  const outcome = await runFix(flowContext(effects, call), 'round-1', [
    finding(),
  ]);

  expect(specs[2]?.prompt).toContain('failed at its undeclared-files step');
  expect(specs).toHaveLength(4);
  expect(outcome.isCommitted).toBe(true);
});
