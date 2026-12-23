import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {newlineCount} from '../../fitness/rules/authoring-helpers.js';
import type {ProcessResult} from '../../util/run-process.js';
import {MANIFEST} from '../fix-companions.js';
import {ok} from './fake-effects.js';
import type {RoundAnswers} from './fix-round-repo.js';
import {
  answersManifest,
  committedFiles,
  fixRound,
  writeResult,
} from './fix-round-repo.js';
import type {ScriptedCall} from './fix-world.js';
import {
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  write,
} from './gate-manifest-repo.js';

const FILE = 'app/a.ts';
const PARTS = 'app/a-parts.ts';
// Sorts before `PARTS`, so git lists it first of the two.
const MORE_PARTS = 'app/a-more.ts';

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'fix-split-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const constants = (from: number, to: number): string =>
  Array.from(
    {length: to - from},
    (_, index) => `const value${from + index} = ${from + index};\n`
  ).join('');

const lineCountOf = (root: string, file: string): number => {
  try {
    return newlineCount(readFileSync(path.join(root, file), 'utf8'));
  } catch {
    return 0;
  }
};

const failing = (output: string): ProcessResult => ({
  exitCode: 1,
  stderr: '',
  stdout: output,
});

const SECURITY_TEST = 'app/a.test.ts';
const SECURITY_PARTS = 'app/a.test-parts.ts';

// The runner's report on each file over the limit, in its own output shape.
const lineLimitRound = (root: string): ProcessResult => {
  const over = [FILE, PARTS, SECURITY_TEST, SECURITY_PARTS].filter(
    (file) => lineCountOf(root, file) > 400
  );

  return over.length === 0 ?
      ok('PASS  line-limit (0s)\n')
    : failing(
        [
          'PASS  shell-lint (1s)',
          'FAIL  line-limit (0s)',
          ...over.map(
            (file) =>
              `  ${file}:1 authoring.harness.growth: The file grew from 260 to 404 lines`
          ),
          '  audited-head re-run on abc1234: 0s, did not reproduce these',
          '  reproduce: ./.gaia/cli/gaia fitness check --base abc',
          'PASS  01-files-present (1s)',
          '',
        ].join('\n')
      );
};

/** A fixer call that writes `files` and declares every one the fix changed so far. */
const edits =
  (root: string, files: Record<string, string>): ScriptedCall =>
  (spec) => {
    for (const [file, text] of Object.entries(files)) write(root, file, text);
    writeResult(
      spec.prompt,
      [FILE, PARTS, MORE_PARTS].filter((file) => lineCountOf(root, file) > 0)
    );

    return undefined;
  };

const GROWN = {[FILE]: constants(0, 404)};

const SPLIT = {
  [FILE]: `import {value0} from './a-parts.js';\n${constants(100, 404)}`,
  [PARTS]: `${constants(0, 100)}export {value0};\n`,
};

// The same move into two new files.
const SPLIT_IN_TWO = {
  [FILE]: `import {value0} from './a-parts.js';\nimport {value50} from './a-more.js';\n${constants(100, 404)}`,
  [MORE_PARTS]: `${constants(50, 100)}export {value50};\n`,
  [PARTS]: `${constants(0, 50)}export {value0};\n`,
};

/** A round whose first fixer call takes the file over the limit. */
const overLimitRound = async (
  repairs: (root: string) => ScriptedCall[],
  answers: RoundAnswers = {}
) =>
  fixRound(scratch, FILE, {
    harness: lineLimitRound,
    ...answers,
    steps: (root) => [edits(root, GROWN), ...repairs(root)],
  });

describe(
  'a fix that takes a file over the harness line limit',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test('is split in the same run and committed, whatever repair was spent before', async () => {
      let rounds = 0;
      const {before, outcome, root, specs, target} = await overLimitRound(
        (repositoryRoot) => [
          edits(repositoryRoot, {}),
          edits(repositoryRoot, SPLIT),
          answersManifest(repositoryRoot, PARTS, [FILE, PARTS]),
        ],
        {
          harness: (repositoryRoot) => {
            rounds += 1;

            return rounds === 1 ?
                failing('FAIL  shell-lint (1s)\n  app/a.sh:3: a finding\n')
              : lineLimitRound(repositoryRoot);
          },
        }
      );

      expect(outcome.abandoned).toBeUndefined();
      expect(outcome.isCommitted).toBe(true);
      expect(target.outcome).toBe('fixed');
      expect(specs[2]?.prompt).toContain('failed at its line-limit step');
      // In git's own order.
      expect(committedFiles(root, before)).toEqual([MANIFEST, PARTS, FILE]);
    });

    test("splits a security writer's own test that the writer took over it", async () => {
      const changed = [FILE, SECURITY_TEST, SECURITY_PARTS];
      const {outcome, specs} = await fixRound(scratch, FILE, {
        harness: lineLimitRound,
        steps: (root) => [
          (spec) => {
            write(root, FILE, constants(0, 10));
            writeResult(
              spec.prompt,
              [FILE],
              [{behavior: 'only owners read', kind: 'access'}]
            );

            return undefined;
          },
          (spec) => {
            const report =
              spec.prompt
                .split(/\s+/)
                .find((word) => word.includes('security-1.json'))
                ?.replace(/security-1\.json.*/, 'security-1.json') ?? '';

            write(root, SECURITY_TEST, constants(0, 404));
            write(
              root,
              path.relative(root, report),
              JSON.stringify([
                {file: SECURITY_TEST, status: 'written', title: 'denies'},
              ])
            );

            return undefined;
          },
          // The manifest step runs first, on the writer's new file.
          answersManifest(root, SECURITY_TEST, [FILE, SECURITY_TEST]),
          (spec) => {
            write(
              root,
              SECURITY_TEST,
              `import {value0} from './a.test-parts.js';\n${constants(100, 404)}`
            );
            write(
              root,
              SECURITY_PARTS,
              `${constants(0, 100)}export {value0};\n`
            );
            writeResult(spec.prompt, changed);

            return undefined;
          },
          answersManifest(root, SECURITY_PARTS, changed),
        ],
      });

      expect(specs[3]?.prompt).toContain('failed at its line-limit step');
      expect(outcome.abandoned).toBeUndefined();
      expect(outcome.isCommitted).toBe(true);
    });

    test('is committed when protected code moves into a protected file', async () => {
      const {outcome} = await overLimitRound(
        (repositoryRoot) => [
          edits(repositoryRoot, SPLIT),
          answersManifest(repositoryRoot, PARTS, [FILE, PARTS]),
        ],
        {isAttended: true, protectedPaths: [FILE, PARTS]}
      );

      expect(outcome.abandoned).toBeUndefined();
      expect(outcome.isCommitted).toBe(true);
    });

    test.each<{
      isAttended?: boolean;
      name: string;
      protectedPaths?: readonly string[];
      reason: string;
      releaseExclude?: string;
      split: Record<string, string>;
    }>([
      {
        isAttended: true,
        name: 'moves protected code into an unprotected file',
        protectedPaths: [FILE],
        reason:
          'its split moved protected code into a file that is not protected',
        split: SPLIT,
      },
      {
        isAttended: true,
        name: 'moves protected code into a protected file and an unprotected one',
        protectedPaths: [FILE, MORE_PARTS],
        reason:
          'its split moved protected code into a file that is not protected',
        split: SPLIT_IN_TWO,
      },
      {
        name: 'would need its own release exclude line',
        reason: 'its split needs a release exclude line the fixer may not add',
        releaseExclude: `# maintainer only\n${FILE}\n`,
        split: SPLIT,
      },
      {
        name: 'changes a moved line',
        reason: 'its split was not a pure move into a new file',
        split: {
          ...SPLIT,
          [PARTS]: SPLIT[PARTS].replace('value7 = 7', 'value7 = 8'),
        },
      },
      {
        name: 'trims lines instead',
        reason: 'its split was not a pure move into a new file',
        split: {[FILE]: constants(0, 399)},
      },
      {
        name: 'leaves the new file over the limit',
        reason: 'its split left a file over it',
        split: {[FILE]: constants(402, 404), [PARTS]: constants(0, 402)},
      },
      {
        name: 'makes a file the fixer may not change',
        protectedPaths: [PARTS],
        reason: 'its split needs a path the fixer may not change',
        split: SPLIT,
      },
    ])(
      'is dropped when the split $name',
      async ({isAttended, protectedPaths, reason, releaseExclude, split}) => {
        // Only the split that passes the driver's check reaches the gate again.
        const {before, outcome, root, target} = await overLimitRound(
          (repositoryRoot) => [
            edits(repositoryRoot, split),
            answersManifest(repositoryRoot, PARTS, [FILE, PARTS]),
          ],
          {isAttended, protectedPaths, releaseExclude}
        );

        expect(outcome.isCommitted).toBe(false);
        expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(before);
        expect(git(root, 'status', '--porcelain')).toBe('');
        expect(target.outcome).toBe('open');
        expect(target.notes.join(' ')).toContain(
          `the fix takes a file over the line limit, and ${reason}`
        );
      }
    );

    test('may add no file when another check failed', async () => {
      const round = fixRound(scratch, FILE, {
        harness: (root) =>
          lineCountOf(root, PARTS) === 0 ?
            failing('FAIL  shell-lint (1s)\n  app/a.sh:3: a finding\n')
          : ok(),
        steps: (root) => [
          edits(root, {[FILE]: constants(0, 10)}),
          edits(root, {[PARTS]: 'export {};\n'}),
          answersManifest(root, PARTS, [FILE, PARTS]),
        ],
      });

      // Past a Major's budget, the whole run parks.
      await expect(round).rejects.toThrow('scope budget');
    });
  }
);
