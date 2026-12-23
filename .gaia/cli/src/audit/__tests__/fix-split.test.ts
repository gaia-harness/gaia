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
  DROPPED_SPLITS,
  edits,
  failing,
  FILE,
  GROWN,
  lineCountOf,
  lineLimitRound,
  lintThenLineLimitRound,
  PARTS,
  SCRIPT,
  SECURITY_PARTS,
  SECURITY_TEST,
  SPLIT,
  splitsSecurityTest,
  writesAccessBehavior,
  writesSecurityTest,
} from './fix-split-round.js';
import type {ScriptedCall} from './fix-world.js';
import {
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  write,
} from './gate-manifest-repo.js';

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

    test('has another check of the same round repaired before the split', async () => {
      const {outcome, specs} = await fixRound(scratch, FILE, {
        harness: lintThenLineLimitRound(),
        steps: (root) => [
          writesAccessBehavior(root),
          writesSecurityTest(root),
          answersManifest(root, SECURITY_TEST, [FILE, SECURITY_TEST]),
          edits(root, {}),
          splitsSecurityTest(root),
          answersManifest(root, SECURITY_PARTS, [
            FILE,
            SECURITY_TEST,
            SECURITY_PARTS,
          ]),
        ],
      });

      expect(specs[3]?.prompt).toContain('failed at its verify-harness step');
      expect(specs[4]?.prompt).toContain('failed at its line-limit step');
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

    test("is dropped when a writer's split test then fails the gate", async () => {
      const changed = [FILE, SECURITY_TEST, SECURITY_PARTS];
      const {before, outcome, root, specs, target} = await fixRound(
        scratch,
        FILE,
        {
          harness: (repositoryRoot) =>
            lineCountOf(repositoryRoot, SECURITY_PARTS) === 0 ?
              lineLimitRound(repositoryRoot)
            : failing(
                `FAIL  shell-lint (1s)\n  ${SECURITY_TEST}:3: a finding\n`
              ),
          steps: (repositoryRoot) => [
            writesAccessBehavior(repositoryRoot),
            writesSecurityTest(repositoryRoot),
            answersManifest(repositoryRoot, SECURITY_TEST, [
              FILE,
              SECURITY_TEST,
            ]),
            splitsSecurityTest(repositoryRoot),
            answersManifest(repositoryRoot, SECURITY_PARTS, changed),
          ],
        }
      );

      // The last call answers the manifest for the split: neither the writer nor
      // the fixer repairs the lint failure.
      expect(specs).toHaveLength(5);
      expect(outcome.isCommitted).toBe(false);
      expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(before);
      expect(target.notes.join(' ')).toContain(
        'its split failed the gate at verify-harness'
      );
    });

    test('is dropped, never repaired, when a split then fails the gate', async () => {
      const {before, outcome, root, specs, target} = await overLimitRound(
        (repositoryRoot) => [
          edits(repositoryRoot, SPLIT),
          answersManifest(repositoryRoot, PARTS, [FILE, PARTS]),
        ],
        {
          harness: (repositoryRoot) =>
            lineCountOf(repositoryRoot, PARTS) === 0 ?
              lineLimitRound(repositoryRoot)
            : failing('FAIL  shell-lint (1s)\n  app/a.sh:3: a finding\n'),
        }
      );

      expect(specs).toHaveLength(3);
      expect(outcome.isCommitted).toBe(false);
      expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(before);
      expect(git(root, 'status', '--porcelain')).toBe('');
      expect(target.notes.join(' ')).toContain(
        'its split failed the gate at verify-harness'
      );
    });

    test('is dropped when the release manifest repair rewrites a file the split made', async () => {
      const {before, outcome, root, target} = await overLimitRound(
        (repositoryRoot) => [
          edits(repositoryRoot, SPLIT),
          (spec) => {
            write(
              repositoryRoot,
              PARTS,
              SPLIT[PARTS].replace('value7 = 7', 'value7 = 8')
            );

            return answersManifest(repositoryRoot, PARTS, [FILE, PARTS])(spec);
          },
        ]
      );

      expect(outcome.isCommitted).toBe(false);
      expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(before);
      expect(target.notes.join(' ')).toContain(
        'its split was changed after the check that it only moved code'
      );
    });

    test.each([
      {listed: ['app/old.ts'], name: 'alone', written: constants(0, 10)},
      {
        listed: [FILE, 'app/old.ts'],
        name: 'beside one it grew',
        written: GROWN[FILE],
      },
    ])(
      'is not split when the runner lists a file the fix did not change, $name',
      async ({listed, written}) => {
        const {outcome, specs, target} = await fixRound(scratch, FILE, {
          harness: () =>
            failing(
              [
                'FAIL  line-limit (0s)',
                ...listed.map((file) => `  ${file}`),
                '',
              ].join('\n')
            ),
          steps: (root) => [edits(root, {[FILE]: written}), edits(root, {})],
        });

        // One ordinary repair, as for any failing step.
        expect(specs).toHaveLength(2);
        expect(specs[1]?.prompt).toContain('failed at its verify-harness step');
        expect(outcome.isCommitted).toBe(false);
        expect(target.notes.join(' ')).toContain(
          'gate failed at verify-harness'
        );
      }
    );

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

    test.each(DROPPED_SPLITS)(
      'is dropped when the split $name',
      async ({reason, split, splitBlocked, ...answers}) => {
        // Only the split that passes the driver's check reaches the gate again.
        const {before, outcome, root, target} = await overLimitRound(
          (repositoryRoot) => [
            edits(repositoryRoot, split, splitBlocked),
            // A refusal of the fixer's own check earns it one more call first.
            answers.verifierErrors === undefined ?
              answersManifest(repositoryRoot, PARTS, [FILE, PARTS])
            : edits(repositoryRoot, {}),
          ],
          answers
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

    test('is dropped when a protected file loses only re-exports to an unprotected file', async () => {
      const wiring = ['b', 'c', 'd', 'e', 'f']
        .map((name) => `export * from './${name}.js';\n`)
        .join('');
      const {outcome, target} = await fixRound(scratch, FILE, {
        harness: lineLimitRound,
        isAttended: true,
        protectedPaths: [FILE],
        steps: (root) => [
          edits(root, {[FILE]: wiring + constants(0, 399)}),
          edits(root, {
            [FILE]: `export * from './a-parts.js';\n${constants(0, 399)}`,
            [PARTS]: wiring,
          }),
          answersManifest(root, PARTS, [FILE, PARTS]),
        ],
      });

      expect(outcome.isCommitted).toBe(false);
      expect(target.notes.join(' ')).toContain(
        'its split of a protected file made a file that is not protected'
      );
    });

    test('of another kind is repaired as for any failing step, never split', async () => {
      const {outcome, specs, target} = await fixRound(scratch, SCRIPT, {
        harness: lineLimitRound,
        steps: (root) => [
          edits(root, {[SCRIPT]: 'echo a\n'.repeat(404)}),
          answersManifest(root, SCRIPT, [SCRIPT]),
          edits(root, {}),
        ],
      });

      expect(specs).toHaveLength(3);
      expect(specs[2]?.prompt).toContain('failed at its verify-harness step');
      expect(outcome.isCommitted).toBe(false);
      expect(target.notes.join(' ')).toContain('gate failed at verify-harness');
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
