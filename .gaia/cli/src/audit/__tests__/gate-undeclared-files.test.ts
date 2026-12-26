import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {MANIFEST} from '../fix-companions.js';
import {runFix} from '../fix.js';
import {ok} from './fake-effects.js';
import {
  answersManifest,
  committedFiles,
  fixRound,
  writeResult,
} from './fix-round-repo.js';
import {
  FILE,
  SECURITY_TEST,
  writesAccessBehavior,
  writesTest,
} from './fix-split-round.js';
import type {ScriptedCall} from './fix-world.js';
import {
  AUDIT,
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
  writer,
} from './fix-world.js';
import {
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  setAsideCopies,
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

// Whether the verifier was told not to judge `file`.
const isExtraDeclared = (argv: readonly string[], file: string): boolean =>
  argv.includes('--extra-declared') &&
  readFileSync(argv[argv.indexOf('--extra-declared') + 1] ?? '', 'utf8')
    .split('\n')
    .includes(file);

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

    test('abandons the fix when the repair leaves it undeclared, and keeps the file in the audit folder', async () => {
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
      expect(setAsideCopies(scratch, HELPER)).toEqual([
        'export const help = 1;\n',
      ]);
    });

    test('that a person saved during the checks ends the fix, kept in the audit folder, after one refusal', async () => {
      const isRefusedFor: boolean[] = [];

      const fixes =
        (root: string): ScriptedCall =>
        (spec) => {
          write(root, FIXED, 'export const help = 1;\n');
          writeResult(spec.prompt, [FIXED]);

          return undefined;
        };
      const {before, outcome, root, specs} = await fixRound(scratch, FIXED, {
        steps: (repositoryRoot) => [
          fixes(repositoryRoot),
          fixes(repositoryRoot),
          fixes(repositoryRoot),
        ],
        verifierErrors: (repositoryRoot, argv) => {
          if (argv.includes('baseline')) return [];

          const isRefused =
            existsSync(path.join(repositoryRoot, 'notes.txt')) &&
            !isExtraDeclared(argv, 'notes.txt');

          isRefusedFor.push(isRefused);
          // Saved once the fixer's first result has passed.
          write(repositoryRoot, 'notes.txt', 'mine');

          return isRefused ?
              [{detail: 'notes.txt', kind: 'undeclared-path'}]
            : [];
        },
      });

      // The gate's repair goes back to the verifier, whose one retry is unspent.
      expect(isRefusedFor).toEqual([false, true, false]);
      expect(specs).toHaveLength(3);
      expect(outcome.abandoned?.message).toBe(
        'gate failed at undeclared-files'
      );
      expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(before);
      expect(existsSync(path.join(root, 'notes.txt'))).toBe(false);
      expect(setAsideCopies(scratch, 'notes.txt')).toEqual(['mine']);
    });

    test('that a person saved during the first call is judged by the gate, not refused twice by the verifier', async () => {
      const refusals: boolean[] = [];

      const fixes =
        (root: string): ScriptedCall =>
        (spec) => {
          write(root, FIXED, 'export const help = 1;\n');
          write(root, 'notes.txt', 'mine');
          writeResult(spec.prompt, [FIXED]);

          return undefined;
        };
      const {outcome} = await fixRound(scratch, FIXED, {
        steps: (repositoryRoot) => [
          fixes(repositoryRoot),
          fixes(repositoryRoot),
          fixes(repositoryRoot),
        ],
        verifierErrors: (_root, argv) => {
          if (argv.includes('baseline')) return [];

          const isRefused = !isExtraDeclared(argv, 'notes.txt');

          refusals.push(isRefused);

          return isRefused ?
              [{detail: 'notes.txt', kind: 'undeclared-path'}]
            : [];
        },
      });

      expect(refusals).toEqual([true, false, false]);
      expect(outcome.abandoned?.message).toBe(
        'gate failed at undeclared-files'
      );
    });

    test('that only a declared folder covers is still refused after the retry', async () => {
      const refusals: boolean[] = [];

      const declaresFolder =
        (root: string): ScriptedCall =>
        (spec) => {
          write(root, FIXED, 'export const help = 1;\n');
          write(root, HELPER, 'export const help = 1;\n');
          writeResult(spec.prompt, [FIXED, 'app/']);

          return undefined;
        };
      const {outcome} = await fixRound(scratch, FIXED, {
        steps: (repositoryRoot) => [
          declaresFolder(repositoryRoot),
          declaresFolder(repositoryRoot),
        ],
        verifierErrors: (_root, argv) => {
          if (argv.includes('baseline')) return [];

          const isRefused = !isExtraDeclared(argv, HELPER);

          refusals.push(isRefused);

          return isRefused ? [{detail: HELPER, kind: 'undeclared-path'}] : [];
        },
      });

      expect(refusals).toEqual([true, true]);
      expect(outcome.isCommitted).toBe(false);
    });

    test('that only a declared folder covers fails the gate until a repair declares it by name', async () => {
      const declares =
        (root: string, declared: string[]): ScriptedCall =>
        (spec) => {
          write(root, FIXED, "export {help} from './a-helper.js';\n");
          write(root, HELPER, 'export const help = 1;\n');
          writeResult(spec.prompt, declared);

          return undefined;
        };
      const {before, gateLog, outcome, root} = await fixRound(scratch, FIXED, {
        steps: (repositoryRoot) => [
          declares(repositoryRoot, [FIXED, 'app/']),
          declares(repositoryRoot, [FIXED, HELPER]),
          answersManifest(repositoryRoot, HELPER, [FIXED, HELPER]),
        ],
        target: {summary: `a defect reaching ${HELPER}`},
      });

      expect(gateLog(1)).toContain(`would leave out:\n  ${HELPER}\n`);
      expect(outcome.isCommitted).toBe(true);
      expect(committedFiles(root, before)).toContain(HELPER);
    });

    test('that a person saved in a declared folder after that check is neither committed nor moved', async () => {
      const {before, outcome, root} = await fixRound(scratch, FIXED, {
        harness: (repositoryRoot) => {
          write(repositoryRoot, 'app/wip.ts', 'mine');

          return ok();
        },
        steps: (repositoryRoot) => [
          (spec) => {
            write(repositoryRoot, FIXED, 'export const help = 1;\n');
            writeResult(spec.prompt, [FIXED, 'app/', 'app/*.ts']);

            return undefined;
          },
        ],
      });

      expect(outcome.isCommitted).toBe(true);
      expect(committedFiles(root, before)).toEqual([FIXED]);
      expect(existsSync(path.join(root, 'app/wip.ts'))).toBe(true);
    });

    test('that is named after a security test goes to the fixer, not to the writer of that test', async () => {
      const output = `${SECURITY_TEST}-snapshots/a.txt`;
      const {outcome, specs} = await fixRound(scratch, FILE, {
        steps: (repositoryRoot) => [
          writesAccessBehavior(repositoryRoot),
          (spec) => {
            write(repositoryRoot, output, 'output');

            return writesTest(
              repositoryRoot,
              SECURITY_TEST,
              'export {};\n'
            )(spec);
          },
          (spec) => {
            rmSync(path.join(repositoryRoot, output));
            writeResult(spec.prompt, [FILE, SECURITY_TEST]);

            return undefined;
          },
          answersManifest(repositoryRoot, SECURITY_TEST, [FILE, SECURITY_TEST]),
        ],
      });

      expect(specs[2]?.step).toMatch(/^fixer-/);
      expect(specs[2]?.prompt).toContain('failed at its undeclared-files step');
      expect(outcome.isCommitted).toBe(true);
    });

    test('stops the run and deletes nothing when no folder can be made for the file', async () => {
      let root = '';
      const stopped = fixRound(scratch, FIXED, {
        steps: (repositoryRoot) => {
          root = repositoryRoot;

          return [
            leavesHelperOut(repositoryRoot),
            (spec) => {
              // A file where the folder goes, so nothing can be moved there.
              write(scratch, 'audit/set-aside', '');

              return leavesHelperOut(repositoryRoot)(spec);
            },
          ];
        },
      });

      await expect(stopped).rejects.toMatchObject({
        message: expect.stringMatching(
          /^a fix was abandoned \(gate failed at undeclared-files\); no folder could be made/
        ) as string,
        verdict: 'parked',
      });
      expect(existsSync(path.join(root, HELPER))).toBe(true);
    });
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

test('the verifier leaves such a file to the gate in the repair of a red security test too, once its retry is spent', async () => {
  const world = newWorld({
    securityRuns: [1, 0],
    untracked: ['notes.txt'],
    verdicts: [['undeclared-path']],
  });
  const effects = worldEffects(world);
  const {files, run} = effects;

  // No declared path covers it.
  effects.run = (command, args, options) =>
    args.includes('--others') && args.includes('--') ?
      ok()
    : run(command, args, options);

  const behaviors = [{behavior: 'only owners read', kind: 'access'}];
  const {call, specs} = scriptedCalls([
    fixer(world, effects, {behaviors}),
    fixer(world, effects, {behaviors}),
    writer(world, effects, {file: 'src/x.test.ts', status: 'written'}),
    fixer(world, effects, {behaviors}),
    fixer(world, effects, {behaviors}),
  ]);

  await runFix(flowContext(effects, call), 'round-1', [finding()]);

  expect(specs[3]?.step).toBe('fixer-1-3');
  expect(files.get(`${AUDIT}/fix-1/extra-3.paths`)).toContain('notes.txt');
});
