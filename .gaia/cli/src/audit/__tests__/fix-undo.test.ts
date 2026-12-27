/** A failed check costs only the fix that broke it: the fixer undoes that one, and the driver proves the rest stayed. */
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ProcessResult} from '../../util/run-process.js';
import {PROSE_SOURCE} from '../state.js';
import type {Finding} from '../state.js';
import {ok} from './fake-effects.js';
import {committedFiles, fixRound, writeResult} from './fix-round-repo.js';
import type {ScriptedCall} from './fix-world.js';
import {finding} from './fix-world.js';
import {
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  write,
} from './gate-manifest-repo.js';

const KEPT = 'app/a.ts';
const BROKEN = 'app/b.ts';
const ORIGINAL = 'export {};\n';
const FIXED = 'export const fixed = 1;\n';
const BREAKS = 'export const breaks = 1;\n';

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'fix-undo-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const broken = (overrides: Partial<Finding> = {}): Finding =>
  finding({file: BROKEN, id: 'review#2', line: 1, ...overrides});

/** The gate's harness step, which fails while app/b.ts holds the breaking fix. */
const failsWhileBroken = (root: string): ProcessResult =>
  git(root, 'diff', 'HEAD', '--', BROKEN).includes('breaks') ?
    {exitCode: 1, stderr: 'app/b.ts breaks a check\n', stdout: ''}
  : ok();

const fixedEntry = (id: string, file: string) => ({
  changed_paths: [file],
  disposition: 'fixed',
  finding_class: `defect/${id}`,
});

const undoneEntry = (id: string) => ({
  changed_paths: [],
  disposition: 'cannot_fix',
  finding_class: `defect/${id}`,
  reason: 'gate: it breaks a check',
});

type Edit = {
  entries: readonly Record<string, unknown>[];
  files: Readonly<Record<string, string>>;
};

/** A fixer call that writes `files` and reports `entries`. */
const edits =
  (root: string, {entries, files}: Edit): ScriptedCall =>
  (spec) => {
    for (const [file, text] of Object.entries(files)) write(root, file, text);

    writeResult(
      spec.prompt,
      Object.entries(files).flatMap(([file, text]) =>
        text === ORIGINAL ? [] : [file]
      ),
      {entries, ids: []}
    );

    return undefined;
  };

const both: Edit = {
  entries: [fixedEntry('review#1', KEPT), fixedEntry('review#2', BROKEN)],
  files: {[BROKEN]: BREAKS, [KEPT]: FIXED},
};

const undone: Edit = {
  entries: [fixedEntry('review#1', KEPT), undoneEntry('review#2')],
  files: {[BROKEN]: ORIGINAL, [KEPT]: FIXED},
};

// A long file, so two findings in it get a hunk each.
const longFile = (changed: Readonly<Record<number, string>>): string =>
  Array.from({length: 40}, (_line, index) => {
    const original = `export const line${index + 1} = 0;`;

    return `${changed[index + 1] ?? original}\n`;
  }).join('');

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

    test('is not undone apart from a security test written for it', async () => {
      const testFile = 'app/access.test.ts';
      const {before, outcome, root} = await fixRound(scratch, KEPT, {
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
          ];
        },
      });

      expect(outcome.abandoned?.message).toContain('security tests');
      expect(outcome.isCommitted).toBe(false);
      expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(before);
    });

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

    test.each<[string, Record<number, string>, string]>([
      ['stays fixed when only the other change went', {2: '// first'}, 'fixed'],
      ['is not reported fixed when its change went too', {}, 'open'],
    ])(
      'in a file it shares: the finding beside it %s',
      async (_name, left, expected) => {
        const shared = finding({file: KEPT, id: 'review#2', line: 30});
        const {before, outcome, root, target} = await fixRound(scratch, KEPT, {
          harness: (repositoryRoot) =>
            git(repositoryRoot, 'diff', 'HEAD', '--', KEPT).includes('breaks') ?
              {exitCode: 1, stderr: 'a check\n', stdout: ''}
            : ok(),
          others: [shared, broken({id: 'review#3'})],
          steps: (repositoryRoot) => {
            write(repositoryRoot, KEPT, longFile({}));
            git(repositoryRoot, 'commit', '-aqm', 'longer');

            const third = fixedEntry('review#3', BROKEN);

            return [
              edits(repositoryRoot, {
                entries: [
                  fixedEntry('review#1', KEPT),
                  fixedEntry('review#2', KEPT),
                  third,
                ],
                files: {
                  [BROKEN]: FIXED,
                  [KEPT]: longFile({
                    2: '// first',
                    30: '// breaks',
                    38: '// more',
                  }),
                },
              }),
              edits(repositoryRoot, {
                entries: [
                  fixedEntry('review#1', KEPT),
                  undoneEntry('review#2'),
                  third,
                ],
                files: {
                  [BROKEN]: FIXED,
                  [KEPT]: longFile({...left, 38: '// more'}),
                },
              }),
            ];
          },
        });

        expect(outcome.isCommitted).toBe(true);
        expect(committedFiles(root, before)).toEqual([KEPT, BROKEN]);
        expect(target.outcome).toBe(expected);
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

    test('is not reported fixed when its change went from a file the undone fix never claimed', async () => {
      const second = finding({file: KEPT, id: 'review#3', line: 30});
      const {outcome, target} = await fixRound(scratch, KEPT, {
        harness: failsWhileBroken,
        others: [broken(), second],
        steps: (repositoryRoot) => {
          write(repositoryRoot, KEPT, longFile({}));
          git(repositoryRoot, 'commit', '-aqm', 'longer');

          const entries = [
            fixedEntry('review#1', KEPT),
            fixedEntry('review#3', KEPT),
          ];

          return [
            edits(repositoryRoot, {
              entries: [...entries, fixedEntry('review#2', BROKEN)],
              files: {
                [BROKEN]: BREAKS,
                [KEPT]: longFile({2: '// first', 30: '// second'}),
              },
            }),
            edits(repositoryRoot, {
              entries: [...entries, undoneEntry('review#2')],
              files: {
                [BROKEN]: ORIGINAL,
                [KEPT]: longFile({2: '// first'}),
              },
            }),
          ];
        },
      });

      expect(outcome.isCommitted).toBe(true);
      expect(second.outcome).toBe('open');
      expect(target.outcome).toBe('open');
    });
  }
);
