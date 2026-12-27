/** A failed check costs only the fix that broke it: the fixer undoes that one, and the driver proves the rest stayed. */
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ProcessResult} from '../../util/run-process.js';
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

const OTHER = 'app/d.ts';

const commitLongFile = (root: string): void => {
  write(root, KEPT, longFile({}));
  git(root, 'commit', '-aqm', 'longer');
};

const failsOnBreaks = (root: string): ProcessResult =>
  git(root, 'diff', 'HEAD', '--', KEPT).includes('breaks') ?
    {exitCode: 1, stderr: 'a check\n', stdout: ''}
  : ok();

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

    // Whether the undo left the other change in the shared file or took it too.
    test.each<[string, Record<number, string>, Finding['severity']]>([
      [
        'left the change of the fix it shares a file with',
        {2: '// first'},
        'Major',
      ],
      ['took the change of the fix it shares a file with', {}, 'Major'],
      ['of a smaller finding took that change', {}, 'Minor'],
    ])(
      'reruns the round without the undone fix when the undo %s',
      async (_name, left, severity) => {
        const shared = finding({
          file: KEPT,
          id: 'review#2',
          line: 30,
          severity,
          ...(severity === 'Minor' ? {source: PROSE_SOURCE} : {}),
        });
        const third = fixedEntry('review#3', BROKEN);
        const first = fixedEntry('review#1', KEPT);
        const {before, outcome, root, specs, state, target} = await fixRound(
          scratch,
          KEPT,
          {
            harness: failsOnBreaks,
            others: [shared, broken({id: 'review#3'})],
            steps: (repositoryRoot) => {
              commitLongFile(repositoryRoot);

              return [
                edits(repositoryRoot, {
                  entries: [first, fixedEntry('review#2', KEPT), third],
                  files: {
                    [BROKEN]: FIXED,
                    [KEPT]: longFile({2: '// first', 30: '// breaks'}),
                  },
                }),
                edits(repositoryRoot, {
                  entries: [first, undoneEntry('review#2'), third],
                  files: {[BROKEN]: FIXED, [KEPT]: longFile(left)},
                }),
                edits(repositoryRoot, {
                  entries: [first, third],
                  files: {[BROKEN]: FIXED, [KEPT]: longFile({2: '// first'})},
                }),
              ];
            },
            target: {line: 2},
          }
        );

        expect(state.fixes.map(({isCommitted}) => isCommitted)).toEqual([
          false,
          true,
        ]);
        expect(specs[2]?.prompt).toContain('/fix-2/');
        expect(outcome.isCommitted).toBe(true);
        expect(committedFiles(root, before)).toEqual([KEPT, BROKEN]);
        expect(target.outcome).toBe('fixed');
        expect(shared.outcome).toBe(severity === 'Minor' ? 'recorded' : 'open');
        expect(shared.notes).toContain('cannot_fix: gate: it breaks a check');
      }
    );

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

    // The undone fix changed the file its neighbour cites, or took back a change
    // its neighbour made in a file that neighbour does not cite.
    test.each<[string, string, string, string[]]>([
      ['cites', KEPT, OTHER, [BROKEN, KEPT]],
      ['claims', OTHER, KEPT, [BROKEN]],
    ])(
      'reruns the round when the undo changed a file that another finding only %s',
      async (_name, citedFile, claimedFile, undoneFiles) => {
        const second = finding({
          file: citedFile,
          fixFiles: [claimedFile],
          id: 'review#3',
          line: 1,
        });
        const {before, outcome, root, state} = await fixRound(scratch, OTHER, {
          harness: failsWhileBroken,
          others: [broken({fixFiles: [KEPT]}), second],
          steps: (repositoryRoot) => {
            write(repositoryRoot, OTHER, ORIGINAL);
            git(repositoryRoot, 'add', OTHER);
            commitLongFile(repositoryRoot);

            const entries = [
              fixedEntry('review#1', OTHER),
              fixedEntry('review#3', claimedFile),
            ];
            const kept = {[claimedFile]: FIXED, [OTHER]: FIXED};

            return [
              edits(repositoryRoot, {
                entries: [
                  ...entries,
                  {
                    ...fixedEntry('review#2', BROKEN),
                    changed_paths: undoneFiles,
                  },
                ],
                files: {[KEPT]: FIXED, ...kept, [BROKEN]: BREAKS},
              }),
              edits(repositoryRoot, {
                entries: [...entries, undoneEntry('review#2')],
                files: {
                  [BROKEN]: ORIGINAL,
                  [KEPT]: longFile({}),
                  [OTHER]: FIXED,
                },
              }),
              edits(repositoryRoot, {entries, files: kept}),
            ];
          },
        });

        expect(state.fixes).toHaveLength(2);
        expect(outcome.isCommitted).toBe(true);
        expect(committedFiles(root, before)).toContain(claimedFile);
        expect(second.outcome).toBe('fixed');
      }
    );

    test('that deletes a weak test loses only that finding, which is recorded', async () => {
      const weak = broken({
        admittedAs: 'weak-test',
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
            const deleting = edits(repositoryRoot, {
              entries: [
                fixedEntry('review#1', KEPT),
                fixedEntry('review#2', BROKEN),
              ],
              files: {[BROKEN]: BREAKS, [KEPT]: FIXED},
            });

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
            : [
                {
                  detail: `${BROKEN}: the file was deleted`,
                  kind: 'weak-test-lost',
                },
              ],
        }
      );

      expect(outcome.isCommitted).toBe(true);
      expect(outcome.dropped).toEqual([weak]);
      expect(committedFiles(root, before)).toEqual([KEPT]);
      expect(target.outcome).toBe('fixed');
      expect(weak.outcome).toBe('recorded');
      expect(weak.notes.join('\n')).toContain('cannot_fix: a fix deleted');
      expect(state.tests.join('\n')).toContain('it deleted a weak test');
    });

    test('undone after the rerun too leaves both undone findings open and commits nothing it lost', async () => {
      const others = [
        finding({file: KEPT, id: 'review#2', line: 30}),
        finding({file: KEPT, id: 'review#3', line: 20}),
      ];
      const first = fixedEntry('review#1', KEPT);
      const third = fixedEntry('review#3', KEPT);
      const {outcome, state, target} = await fixRound(scratch, KEPT, {
        harness: failsOnBreaks,
        others,
        steps: (repositoryRoot) => {
          commitLongFile(repositoryRoot);

          const breaking = longFile({2: '// first', 20: '// breaks'});
          const undo = longFile({2: '// first'});

          return [
            edits(repositoryRoot, {
              entries: [first, fixedEntry('review#2', KEPT), third],
              files: {[KEPT]: breaking},
            }),
            edits(repositoryRoot, {
              entries: [first, undoneEntry('review#2'), third],
              files: {[KEPT]: undo},
            }),
            edits(repositoryRoot, {
              entries: [first, third],
              files: {[KEPT]: breaking},
            }),
            edits(repositoryRoot, {
              entries: [first, undoneEntry('review#3')],
              files: {[KEPT]: undo},
            }),
          ];
        },
        target: {line: 2},
      });

      expect(outcome.isCommitted).toBe(false);
      expect(state.fixes).toHaveLength(2);
      expect([target, ...others].map((one) => one.outcome)).toEqual([
        'open',
        'open',
        'open',
      ]);
    });
  }
);
