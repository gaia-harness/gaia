import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {withExemption} from '../../util/length-exemption.js';
import {MANIFEST} from '../fix-companions.js';
import {ok} from './fake-effects.js';
import type {RoundAnswers} from './fix-round-repo.js';
import {answersManifest, committedFiles, fixRound} from './fix-round-repo.js';
import {
  constants,
  edits,
  failing,
  failuresLine,
  FILE,
  GROWN,
  lineCountOf,
  lineLimitRound,
  PARTS,
  SCRIPT,
  SECURITY_PARTS,
  SECURITY_TEST,
  SPLIT,
  splitsSecurityTest,
  textOf,
  UNDONE_SPLITS,
  writesAccessBehavior,
  writesSecurityTest,
} from './fix-split-round.js';
import type {ScriptedCall} from './fix-world.js';
import {
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  setAsideCopies,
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

/** Checks that the round committed the unsplit fix, `file` exempted. */
const expectKeptUnsplit = (
  {
    before,
    outcome,
    root,
    target,
  }: Pick<
    Awaited<ReturnType<typeof fixRound>>,
    'before' | 'outcome' | 'root' | 'target'
  >,
  file: string,
  text: string
): void => {
  expect(outcome.abandoned).toBeUndefined();
  expect(outcome.isCommitted).toBe(true);
  expect(target.outcome).toBe('fixed');
  expect(textOf(root, file)).toBe(withExemption(text, file, 'harness'));
  expect(committedFiles(root, before)).not.toContain(PARTS);
  expect(git(root, 'status', '--porcelain')).toBe('');
};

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
      expect(specs[1]?.prompt).toContain('an import may drop or gain names');
      expect(specs[1]?.prompt).toContain(
        'keep every module the original imported still imported'
      );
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
                  failuresLine({'line-limit': [FILE]}),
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

    test("keeps a writer's test unsplit when its split then fails the gate", async () => {
      const changed = [FILE, SECURITY_TEST, SECURITY_PARTS];
      const round = await fixRound(scratch, FILE, {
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
        ],
      });

      // The last call answers the manifest for the split: neither the writer
      // nor the fixer repairs the lint failure.
      expect(round.specs).toHaveLength(5);
      expectKeptUnsplit(round, SECURITY_TEST, constants(0, 404));
      expect(textOf(round.root, SECURITY_PARTS)).toBe('');
    });

    test('is kept unsplit, with no repair, when a split then fails the gate', async () => {
      const round = await overLimitRound(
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

      expect(round.specs).toHaveLength(3);
      expectKeptUnsplit(round, FILE, GROWN[FILE]);
      // The manifest's answer for the new file went back with the split.
      expect(committedFiles(round.root, round.before)).toEqual([FILE]);
      expect(round.eventField('fix-split-undone', 'reason')).toEqual([
        'the gate failed at verify-harness after a split',
      ]);
    });

    test('is kept unsplit, a file no result declares moved aside, when one turns up after the split', async () => {
      const round = await overLimitRound((repositoryRoot) => [
        edits(repositoryRoot, SPLIT),
        (spec) => {
          write(repositoryRoot, 'notes.txt', 'mine');

          return answersManifest(repositoryRoot, PARTS, [FILE, PARTS])(spec);
        },
      ]);

      expect(round.specs).toHaveLength(3);
      expectKeptUnsplit(round, FILE, GROWN[FILE]);
      expect(round.eventField('fix-split-undone', 'reason')).toEqual([
        'the gate failed at undeclared-files after a split',
      ]);
      expect(setAsideCopies(scratch, 'notes.txt')).toEqual(['mine']);
    });

    test('is kept unsplit when the release manifest repair rewrites a file the split made', async () => {
      const round = await overLimitRound((repositoryRoot) => [
        edits(repositoryRoot, SPLIT),
        (spec) => {
          write(
            repositoryRoot,
            PARTS,
            SPLIT[PARTS].replace('value7 = 7', 'value7 = 8')
          );

          return answersManifest(repositoryRoot, PARTS, [FILE, PARTS])(spec);
        },
      ]);

      expectKeptUnsplit(round, FILE, GROWN[FILE]);
      expect(round.eventField('fix-split-undone', 'reason')).toEqual([
        `${PARTS} changed after its split was checked`,
      ]);
    });

    test('is kept unsplit when the release manifest still fails after its repair', async () => {
      const round = await overLimitRound((repositoryRoot) => [
        edits(repositoryRoot, SPLIT),
        edits(repositoryRoot, {}),
      ]);

      expectKeptUnsplit(round, FILE, GROWN[FILE]);
    });

    test('is dropped as before when another check fails and its repair does not help', async () => {
      const {before, outcome, root, target} = await overLimitRound(
        (repositoryRoot) => [edits(repositoryRoot, {})],
        {
          harness: () =>
            failing(
              `FAIL  shell-lint (1s)\nFAIL  line-limit (0s)\n  ${FILE}\n${failuresLine({'line-limit': [FILE], 'shell-lint': ['app/b.sh']})}\n`
            ),
        }
      );

      expect(outcome.isCommitted).toBe(false);
      expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(before);
      expect(target.notes.join(' ')).toContain('gate failed at verify-harness');
    });

    test("is dropped when the runner's own check does not read the marker", async () => {
      const {outcome, specs, target} = await fixRound(scratch, SCRIPT, {
        harness: (root) =>
          lineCountOf(root, SCRIPT) > 400 ?
            failing(`${failuresLine({'line-limit': [SCRIPT]})}\n`)
          : ok(),
        steps: (root) => [
          edits(root, {[SCRIPT]: 'echo a\n'.repeat(404)}),
          answersManifest(root, SCRIPT, [SCRIPT]),
        ],
      });

      expect(specs).toHaveLength(2);
      expect(outcome.isCommitted).toBe(false);
      expect(target.notes.join(' ')).toContain('merge the base branch');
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
                failuresLine({'line-limit': listed}),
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

    test.each(UNDONE_SPLITS)(
      'is kept unsplit when the split $name',
      async ({reason, split, splitBlocked, ...answers}) => {
        // Only the split that passes the driver's check reaches the gate again.
        const round = await overLimitRound(
          (repositoryRoot) => [
            edits(repositoryRoot, split, splitBlocked),
            // A refusal of the fixer's own check earns it one more call first.
            answers.verifierErrors === undefined ?
              answersManifest(repositoryRoot, PARTS, [FILE, PARTS])
            : edits(repositoryRoot, {}),
          ],
          answers
        );

        expectKeptUnsplit(round, FILE, GROWN[FILE]);
        expect(round.eventField('fix-split-undone', 'reason')).toEqual([
          expect.stringContaining(reason),
        ]);
      }
    );

    test('is exempted with no split when a new file would need its own release exclude line', async () => {
      const round = await overLimitRound(() => [], {
        releaseExclude: `# maintainer only\n${FILE}\n`,
      });

      expect(round.specs).toHaveLength(1);
      expectKeptUnsplit(round, FILE, GROWN[FILE]);
    });

    test('is kept unsplit when a protected file loses only re-exports to an unprotected file', async () => {
      const wiring = ['b', 'c', 'd', 'e', 'f']
        .map((name) => `export * from './${name}.js';\n`)
        .join('');
      const round = await fixRound(scratch, FILE, {
        harness: lineLimitRound,
        isAttended: true,
        protectedPaths: [FILE],
        steps: (root) => [
          edits(root, {[FILE]: wiring + constants(0, 399)}),
          edits(root, {
            [FILE]: `export * from './a-parts.js';\n${constants(0, 399)}`,
            [PARTS]: wiring,
          }),
        ],
      });

      expectKeptUnsplit(round, FILE, wiring + constants(0, 399));
    });

    test('of another kind is exempted, with no repair for its length', async () => {
      const text = `#!/usr/bin/env bash\n${'echo a\n'.repeat(404)}`;
      const round = await fixRound(scratch, SCRIPT, {
        harness: lineLimitRound,
        steps: (root) => [
          edits(root, {[SCRIPT]: text}),
          answersManifest(root, SCRIPT, [SCRIPT]),
        ],
      });

      expect(round.specs).toHaveLength(2);
      expectKeptUnsplit(round, SCRIPT, text);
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
