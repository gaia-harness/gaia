/** A failed check costs only the fix that broke it: the fixer undoes that one, and the driver proves the rest stayed. */
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {PROSE_SOURCE, TEST_VALUE_SOURCE} from '../state.js';
import type {Finding} from '../state.js';
import {ok} from './fake-effects.js';
import {committedFiles, fixRound, writeResult} from './fix-round-repo.js';
import {
  BREAKS,
  BROKEN,
  broken,
  edits,
  failsWhileBroken,
  FIXED,
  fixedEntry,
  git,
  KEPT,
  longFile,
  ORIGINAL,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  undoneEntry,
  write,
} from './fix-undo-world.js';
import type {Edit, ScriptedCall} from './fix-undo-world.js';
import {finding} from './fix-world.js';

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'fix-undo-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const both: Edit = {
  entries: [fixedEntry('review#1', KEPT), fixedEntry('review#2', BROKEN)],
  files: {[BROKEN]: BREAKS, [KEPT]: FIXED},
};

const undone: Edit = {
  entries: [fixedEntry('review#1', KEPT), undoneEntry('review#2')],
  files: {[BROKEN]: ORIGINAL, [KEPT]: FIXED},
};

describe(
  'a fix that fails a check beside another fix',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test.each<[string, Edit[]]>([
      ['at the first failure', [both, undone]],
      ['once its repair did not help', [both, both, undone]],
      [
        'by the driver, when the fixer gives it up and leaves its change',
        [both, {...undone, files: {[BROKEN]: BREAKS, [KEPT]: FIXED}}],
      ],
    ])('is undone alone %s', async (_when, answers) => {
      const other = broken();
      const {before, outcome, root, specs, target} = await fixRound(
        scratch,
        KEPT,
        {
          harness: failsWhileBroken,
          others: [other],
          steps: (repositoryRoot) =>
            answers.map((answer) => edits(repositoryRoot, answer)),
        }
      );

      expect(outcome.isCommitted).toBe(true);
      expect(committedFiles(root, before)).toEqual([KEPT]);
      expect(target.outcome).toBe('fixed');
      expect(other.outcome).toBe('open');
      expect(other.notes).toEqual(['cannot_fix: gate: it breaks a check']);
      expect(specs).toHaveLength(answers.length);
      expect(specs.at(-1)?.prompt.includes('Make no new repair')).toBe(
        answers.length > 2
      );
    });

    test('is not undone apart from a security test written for it, so the round runs again without it', async () => {
      const testFile = 'app/access.test.ts';
      const run = await fixRound(scratch, KEPT, {
        harness: failsWhileBroken,
        others: [broken()],
        steps: (repositoryRoot) => {
          // Already tracked, so the writer adds no file the manifest lacks.
          write(repositoryRoot, testFile, ORIGINAL);
          git(repositoryRoot, 'add', testFile);
          git(repositoryRoot, 'commit', '-qm', 'access test');

          const declaring =
            (answer: Edit): ScriptedCall =>
            (spec) => {
              for (const [file, text] of Object.entries(answer.files)) {
                write(repositoryRoot, file, text);
              }

              writeResult(spec.prompt, [KEPT, BROKEN], {
                entries: answer.entries,
                ids: [],
                securityBehaviors: [
                  {behavior: 'only owners read', kind: 'access'},
                ],
              });

              return undefined;
            };

          return [
            declaring(both),
            (spec) => {
              write(repositoryRoot, testFile, FIXED);
              writeFileSync(
                /Report: (\S+)/.exec(spec.prompt)?.[1] ?? '',
                JSON.stringify([
                  {
                    behavior: 'only owners read',
                    file: testFile,
                    reason: '',
                    status: 'written',
                    title: 'refuses a stranger',
                  },
                ])
              );

              return undefined;
            },
            declaring(undone),
            edits(repositoryRoot, {
              entries: [fixedEntry('review#1', KEPT)],
              files: {[KEPT]: FIXED},
            }),
          ];
        },
      });

      expect(run.state.fixes[0]?.outcome).toContain('security tests');
      expect(run.outcome.isCommitted).toBe(true);
      expect(committedFiles(run.root, run.before)).toEqual([KEPT]);
      expect(git(run.root, 'show', `HEAD:${testFile}`)).toBe(ORIGINAL);
      expect(run.state.securityTests).toEqual([]);
      expect(run.target.outcome).toBe('fixed');
    });

    test.each<[Finding['severity'], Finding['outcome']]>([
      ['Minor', 'recorded'],
      ['Major', 'open'],
    ])(
      'whose added line no finding cites reruns the round without its %s, and keeps the Major beside it',
      async (severity, expected) => {
        const other = finding({
          file: KEPT,
          id: 'prose-check#1',
          line: 10,
          severity,
          source: PROSE_SOURCE,
        });
        const majorFix = {30: '// major'};
        const {before, outcome, root, target} = await fixRound(scratch, KEPT, {
          harness: (repositoryRoot) =>
            git(repositoryRoot, 'diff', 'HEAD', '--', KEPT).includes('breaks') ?
              {exitCode: 1, stderr: 'a check\n', stdout: ''}
            : ok(),
          others: [other],
          steps: (repositoryRoot) => {
            write(repositoryRoot, KEPT, longFile({}));
            git(repositoryRoot, 'commit', '-aqm', 'longer');

            return [
              edits(repositoryRoot, {
                entries: [
                  fixedEntry('review#1', KEPT),
                  fixedEntry('prose-check#1', KEPT),
                ],
                files: {
                  [KEPT]: longFile({
                    ...majorFix,
                    2: '// import',
                    10: '// breaks',
                  }),
                },
              }),
              edits(repositoryRoot, {
                entries: [
                  fixedEntry('review#1', KEPT),
                  undoneEntry('prose-check#1'),
                ],
                files: {[KEPT]: longFile(majorFix)},
              }),
              edits(repositoryRoot, {
                entries: [fixedEntry('review#1', KEPT)],
                files: {[KEPT]: longFile(majorFix)},
              }),
            ];
          },
          target: {line: 30},
        });

        expect(outcome.isCommitted).toBe(true);
        expect(committedFiles(root, before)).toEqual([KEPT]);
        expect(target.outcome).toBe('fixed');
        expect(other.outcome).toBe(expected);
      }
    );

    test('takes no finding above it along when the undo does not help either', async () => {
      const minor = broken({
        id: 'prose-check#1',
        severity: 'Minor',
        source: PROSE_SOURCE,
      });
      const stuck: Edit = {
        ...both,
        entries: [
          fixedEntry('review#1', KEPT),
          fixedEntry('prose-check#1', BROKEN),
        ],
      };
      const {before, outcome, root, state, target} = await fixRound(
        scratch,
        KEPT,
        {
          harness: failsWhileBroken,
          others: [minor],
          steps: (repositoryRoot) => [
            ...[stuck, stuck, stuck].map((answer) =>
              edits(repositoryRoot, answer)
            ),
            edits(repositoryRoot, {
              entries: [fixedEntry('review#1', KEPT)],
              files: {[KEPT]: FIXED},
            }),
          ],
        }
      );

      expect(outcome.isCommitted).toBe(true);
      expect(committedFiles(root, before)).toEqual([KEPT]);
      expect(target.outcome).toBe('fixed');
      expect(minor.outcome).toBe('open');
      expect(state.tests.join('\n')).toContain(
        'the round ran again without its smaller findings'
      );
    });

    test('takes the bundle rebuilt from the undone CLI source back and keeps the other fix', async () => {
      const source = '.gaia/cli/src/broken.ts';
      const bundle = '.gaia/cli/gaia';
      const {before, outcome, root, target} = await fixRound(scratch, KEPT, {
        harness: (repositoryRoot) =>
          git(repositoryRoot, 'diff', 'HEAD', '--', source).includes('breaks') ?
            {exitCode: 1, stderr: 'a check\n', stdout: ''}
          : ok(),
        others: [finding({file: source, id: 'review#2', line: 1})],
        // Stands in for the bundle build, which reads the source in the tree.
        pnpm: (repositoryRoot) => {
          if (git(repositoryRoot, 'diff', 'HEAD', '--', source) !== '') {
            write(repositoryRoot, bundle, BREAKS);
          }

          return ok();
        },
        steps: (repositoryRoot) => {
          // Only the copied CLI stays ignored: the gate stages what it commits.
          write(
            repositoryRoot,
            '.git/info/exclude',
            '.gaia/cli/gaia-maintainer\n'
          );
          write(
            repositoryRoot,
            '.gitattributes',
            `${bundle} linguist-generated\n`
          );
          write(repositoryRoot, source, ORIGINAL);
          write(repositoryRoot, bundle, ORIGINAL);
          git(repositoryRoot, 'add', '.gitattributes', source, bundle);
          git(repositoryRoot, 'commit', '-qm', 'cli source and bundle');

          return [
            edits(repositoryRoot, {
              entries: [
                fixedEntry('review#1', KEPT),
                fixedEntry('review#2', source),
              ],
              files: {[KEPT]: FIXED, [source]: BREAKS},
            }),
            edits(repositoryRoot, {
              entries: [fixedEntry('review#1', KEPT), undoneEntry('review#2')],
              files: {[KEPT]: FIXED, [source]: ORIGINAL},
            }),
          ];
        },
      });

      expect(outcome.isCommitted).toBe(true);
      expect(committedFiles(root, before)).toEqual([KEPT]);
      expect(target.outcome).toBe('fixed');
    });

    test.each([
      [
        'deletes a weak test',
        'weak-test-lost',
        `${BROKEN}: the file was deleted`,
        BROKEN,
      ],
      ['deletes another test', 'test-deleted', BROKEN, 'app/weak.test.ts'],
      [
        'changes a test in another file',
        'weak-test-lost',
        `${BROKEN}: the test 'saves', which no entry names, was changed`,
        'app/weak.test.ts',
      ],
    ])(
      'for a weak test that %s loses only that finding',
      async (_name, kind, detail, file) => {
        const weak = broken({
          admittedAs: 'weak-test',
          file,
          severity: 'Minor',
          source: TEST_VALUE_SOURCE,
        });
        const {before, outcome, root, state, target} = await fixRound(
          scratch,
          KEPT,
          {
            isAuthoredMinorTaken: true,
            others: [weak],
            steps: (repositoryRoot) => {
              const deleting = edits(repositoryRoot, both);

              return [
                deleting,
                deleting,
                edits(repositoryRoot, {
                  entries: [fixedEntry('review#1', KEPT)],
                  files: {[KEPT]: FIXED},
                }),
              ];
            },
            verifierErrors: (repositoryRoot) =>
              failsWhileBroken(repositoryRoot).exitCode === 0 ?
                []
              : [{detail, kind}],
          }
        );

        expect(outcome.isCommitted).toBe(true);
        expect(outcome.dropped).toEqual([weak]);
        expect(committedFiles(root, before)).toEqual([KEPT]);
        expect(target.outcome).toBe('fixed');
        expect(state.findings).not.toContain(weak);
        expect(state.tests.join('\n')).toContain(
          'the round ran again without the fix that failed a check'
        );
        expect(state.tests.join('\n')).toContain(
          kind === 'test-deleted' ? 'it deleted a test' : (
            'it lost, stopped or changed a test it may not'
          )
        );
      }
    );
  }
);
