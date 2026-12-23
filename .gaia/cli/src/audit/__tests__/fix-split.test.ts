import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {MANIFEST} from '../fix-companions.js';
import {ok} from './fake-effects.js';
import type {RoundAnswers} from './fix-round-repo.js';
import {answersManifest, committedFiles, fixRound} from './fix-round-repo.js';
import {
  constants,
  edits,
  failing,
  FILE,
  GROWN,
  lineCountOf,
  lineLimitRound,
  MORE_PARTS,
  PARTS,
  SCRIPT,
  SCRIPT_PARTS,
  SECURITY_PARTS,
  SECURITY_TEST,
  SPLIT,
  SPLIT_IN_TWO,
  splitsSecurityTest,
  writesAccessBehavior,
  writesSecurityTest,
} from './fix-split-round.js';
import type {ScriptedCall} from './fix-world.js';
import {git, REAL_CLI_TIMEOUT_MILLISECONDS} from './gate-manifest-repo.js';

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'fix-split-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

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
          writesAccessBehavior(root),
          writesSecurityTest(root),
          // The manifest step runs first, on the writer's new file.
          answersManifest(root, SECURITY_TEST, [FILE, SECURITY_TEST]),
          splitsSecurityTest(root),
          answersManifest(root, SECURITY_PARTS, changed),
        ],
      });

      expect(specs[3]?.prompt).toContain('failed at its line-limit step');
      expect(outcome.abandoned).toBeUndefined();
      expect(outcome.isCommitted).toBe(true);
    });

    test('is told how to split when its merge base has no split prompt', async () => {
      const {outcome, specs} = await overLimitRound(
        (repositoryRoot) => [
          edits(repositoryRoot, SPLIT),
          answersManifest(repositoryRoot, PARTS, [FILE, PARTS]),
        ],
        {isSplitPromptMissing: true}
      );

      expect(specs[0]?.prompt).not.toContain('FAIL  line-limit');
      expect(specs[1]?.prompt).toContain('create a new file beside it');
      expect(outcome.isCommitted).toBe(true);
    });

    test('is split when the runner lists a bare path after an excused one', async () => {
      const {outcome, specs} = await overLimitRound(
        (repositoryRoot) => [
          edits(repositoryRoot, SPLIT),
          answersManifest(repositoryRoot, PARTS, [FILE, PARTS]),
        ],
        {
          harness: (repositoryRoot) =>
            lineCountOf(repositoryRoot, FILE) > 400 ?
              failing(
                [
                  'PRE-EXISTING  line-limit (0s): also fails on abc1234; not caused by your changes',
                  '  app/old.ts:1 authoring.harness.growth: The file grew',
                  'FAIL  line-limit (0s)',
                  `  ${FILE}`,
                  '',
                ].join('\n')
              )
            : ok(),
        }
      );

      expect(specs[1]?.prompt).toContain('failed at its line-limit step');
      expect(outcome.isCommitted).toBe(true);
    });

    test('is split when later checks print more than the log keeps', async () => {
      const {outcome, specs} = await overLimitRound(
        (repositoryRoot) => [
          edits(repositoryRoot, SPLIT),
          answersManifest(repositoryRoot, PARTS, [FILE, PARTS]),
        ],
        {
          harness: (repositoryRoot) => {
            const round = lineLimitRound(repositoryRoot);

            return round.exitCode === 0 ?
                round
              : {...round, stdout: `${round.stdout}${'leak\n'.repeat(5000)}`};
          },
        }
      );

      expect(specs[1]?.prompt).toContain('failed at its line-limit step');
      expect(outcome.isCommitted).toBe(true);
    });

    test("is dropped when a repair of a writer's split test is refused", async () => {
      let isWriterRefused = false;
      const changed = [FILE, SECURITY_TEST, SECURITY_PARTS];
      const {before, outcome, root, target} = await fixRound(scratch, FILE, {
        harness: (repositoryRoot) =>
          lineCountOf(repositoryRoot, SECURITY_PARTS) === 0 ?
            lineLimitRound(repositoryRoot)
          : failing(`FAIL  shell-lint (1s)\n  ${SECURITY_TEST}:3: a finding\n`),
        steps: (repositoryRoot) => [
          writesAccessBehavior(repositoryRoot),
          writesSecurityTest(repositoryRoot),
          answersManifest(repositoryRoot, SECURITY_TEST, [FILE, SECURITY_TEST]),
          splitsSecurityTest(repositoryRoot),
          answersManifest(repositoryRoot, SECURITY_PARTS, changed),
          () => {
            isWriterRefused = true;

            return undefined;
          },
        ],
        verifierErrors: (_root, argv) =>
          isWriterRefused && argv.includes('--writer-snapshot') ?
            [{detail: SECURITY_TEST, kind: 'assertion-removed'}]
          : [],
      });

      expect(outcome.isCommitted).toBe(false);
      expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(before);
      expect(target.notes.join(' ')).toContain(
        'a security test repair was refused after a split'
      );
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
      isProtectedSetUnread?: boolean;
      name: string;
      protectedPaths?: readonly string[];
      reason: string;
      releaseExclude?: string;
      split: Record<string, string>;
      splitBlocked?: string;
      unofferedPaths?: readonly string[];
      verifierErrors?: NonNullable<RoundAnswers['verifierErrors']>;
    }>([
      {
        isAttended: true,
        name: 'moves protected code into an unprotected file',
        protectedPaths: [FILE],
        reason:
          'its split of a protected file made a file that is not protected',
        split: SPLIT,
      },
      {
        isAttended: true,
        name: 'moves protected code into a protected file and an unprotected one',
        protectedPaths: [FILE, MORE_PARTS],
        reason:
          'its split of a protected file made a file that is not protected',
        split: SPLIT_IN_TWO,
      },
      {
        isAttended: true,
        isProtectedSetUnread: true,
        name: 'cannot be checked against the protected set',
        reason:
          'its split of a protected file made a file that is not protected',
        split: SPLIT,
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
      {
        name: 'makes a file no specialist audit was offered for',
        reason: 'its split needs a path the fixer may not change',
        split: SPLIT,
        unofferedPaths: [PARTS],
      },
      {
        name: 'makes a file the fix verifier refuses as an enforcement path',
        reason: 'its split needs a path the fixer may not change',
        split: SPLIT,
        verifierErrors: (root) =>
          lineCountOf(root, PARTS) === 0 ?
            []
          : [{detail: PARTS, kind: 'enforcement-path'}],
      },
      {
        name: 'takes an assertion out of a test file',
        reason: 'its split took a test or an assertion out of a test file',
        split: SPLIT,
        // Only the check that exempts no file sees the loss.
        verifierErrors: (_root, argv) =>
          argv.includes('--writer-snapshot') ?
            [{detail: FILE, kind: 'assertion-removed'}]
          : [],
      },
      {
        name: 'cannot be checked for a lost test',
        reason: 'the check for a lost test could not run on its split',
        split: SPLIT,
        verifierErrors: (_root, argv) =>
          argv.includes('--writer-snapshot') ?
            [{detail: 'cannot record the working tree', kind: 'bad-input'}]
          : [],
      },
      {
        name: 'finds no name it may give a new file',
        reason:
          'protected or forbidden paths leave its split no name for a new file',
        split: {},
        splitBlocked: 'every name beside it is protected',
      },
    ])(
      'is dropped when the split $name',
      async ({
        isAttended,
        isProtectedSetUnread,
        protectedPaths,
        reason,
        releaseExclude,
        split,
        splitBlocked,
        unofferedPaths,
        verifierErrors,
      }) => {
        // Only the split that passes the driver's check reaches the gate again.
        const {before, outcome, root, target} = await overLimitRound(
          (repositoryRoot) => [
            edits(repositoryRoot, split, splitBlocked),
            // A refusal of the fixer's own check earns it one more call first.
            verifierErrors === undefined ?
              answersManifest(repositoryRoot, PARTS, [FILE, PARTS])
            : edits(repositoryRoot, {}),
          ],
          {
            isAttended,
            isProtectedSetUnread,
            protectedPaths,
            releaseExclude,
            unofferedPaths,
            verifierErrors,
          }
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

    test('is dropped when a protected script loses only source lines to an unprotected file', async () => {
      const sources = '. ./b-lib.sh\n. ./c-lib.sh\n. ./d-lib.sh\n';
      const code = 'echo a\n'.repeat(399);
      const {outcome, target} = await fixRound(scratch, SCRIPT, {
        harness: lineLimitRound,
        isAttended: true,
        protectedPaths: [SCRIPT],
        steps: (root) => [
          edits(root, {[SCRIPT]: sources + code}),
          answersManifest(root, SCRIPT, [SCRIPT]),
          edits(root, {
            [SCRIPT]: `. ./a-parts.sh\n${code}`,
            [SCRIPT_PARTS]: sources,
          }),
          answersManifest(root, SCRIPT_PARTS, [SCRIPT, SCRIPT_PARTS]),
        ],
      });

      expect(outcome.isCommitted).toBe(false);
      expect(target.notes.join(' ')).toContain(
        'its split of a protected file made a file that is not protected'
      );
    });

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
