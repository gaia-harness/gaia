// gaia-line-limit: exempt until this file is split
/** Whether an undo that changed a file of a kept fix costs the round: it runs again without the undone finding, and once without its Minors. */
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ProcessResult} from '../../util/run-process.js';
import type {FixSession} from '../fix-session.js';
import {restorePointOf, undoSplit} from '../fix-split-undo.js';
import {settleUndone} from '../fix-undo.js';
import type {BeforeRepair} from '../fix-undo.js';
import {emptyAuditState, PROSE_SOURCE} from '../state.js';
import type {Finding} from '../state.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {committedFiles, fixRound} from './fix-round-repo.js';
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
import {finding} from './fix-world.js';

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'fix-undo-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const OTHER = 'app/d.ts';

test('a fix that stands again is no longer counted as undone', () => {
  const effects = fakeEffects();
  const session = {
    attempts: 1,
    context: {auditFolder: '/audit', effects, state: emptyAuditState()},
    folder: '/audit/fix-1',
    resultFile: '/result.json',
    securityPaths: [],
    targets: [finding()],
    undoneIds: new Set<string>(),
  } as unknown as FixSession;

  // A refused split puts the set back with the tree.
  const restorePoint = restorePointOf(session);
  session.undoneIds = new Set(['review#1']);
  undoSplit(session, {files: [], reason: 'refused', restorePoint});

  expect([...(session.undoneIds ?? [])]).toEqual([]);

  // A later repair makes the undone fix again.
  session.undoneIds = new Set(['review#1']);
  effects.files.set(
    '/result.json',
    JSON.stringify({results: [fixedEntry('review#1', KEPT)]})
  );
  settleUndone(session, {entries: []});

  expect([...session.undoneIds]).toEqual([]);
});

test.each(['write-tree', 'diff-tree'])(
  'abandons the round when git %s cannot show what an undo changed',
  (failing) => {
    const effects = fakeEffects({
      onRun: ({args}) => (args.includes(failing) ? fail() : undefined),
    });
    const session = {
      attempts: 1,
      context: {
        auditFolder: '/audit',
        effects,
        root: '/repo',
        state: emptyAuditState(),
      },
      folder: '/audit/fix-1',
      resultFile: '/result.json',
      targets: [finding(), finding({id: 'review#2'})],
      writers: new Set(),
    } as unknown as FixSession;
    const entries = ['review#1', 'review#2'].map((findingClass) => ({
      changedPaths: [KEPT],
      disposition: 'fixed',
      findingClass: `defect/${findingClass}`,
    }));

    effects.files.set(
      '/result.json',
      JSON.stringify({
        results: [fixedEntry('review#1', KEPT), undoneEntry('review#2')],
      })
    );

    expect(() => {
      settleUndone(session, {
        entries: entries as unknown as BeforeRepair['entries'],
        tree: 'before',
      });
    }).toThrow('git could not show what an undone fix took with it');
  }
);

const commitLongFile = (root: string): void => {
  write(root, KEPT, longFile({}));
  git(root, 'commit', '-aqm', 'longer');
};

const failsOnBreaks = (root: string): ProcessResult =>
  git(root, 'diff', 'HEAD', '--', KEPT).includes('breaks') ?
    {exitCode: 1, stderr: 'a check\n', stdout: ''}
  : ok();

describe(
  'an undone fix that shares a file with a kept one',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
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

    // The undone fix changed the file its neighbour cites, or took back a change
    // its neighbour made in a file that neighbour does not cite.
    test.each<[string, string, string, string[], string?]>([
      ['cites', KEPT, OTHER, [BROKEN, KEPT]],
      ['cites with a note', KEPT, OTHER, [BROKEN, KEPT], ' (the guard)'],
      ['claims', OTHER, KEPT, [BROKEN]],
    ])(
      'reruns the round when the undo changed a file that another finding only %s',
      async (_name, citedFile, claimedFile, undoneFiles, note) => {
        const second = finding({
          file: `${citedFile}${note ?? ''}`,
          ...(note === undefined ? {} : {trackedFile: citedFile}),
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

    test('undone after the rerun and in the last resort too commits nothing and leaves every finding open', async () => {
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
            edits(repositoryRoot, {
              entries: [first],
              files: {[KEPT]: breaking},
            }),
            edits(repositoryRoot, {
              entries: [undoneEntry('review#1')],
              files: {[KEPT]: ORIGINAL},
            }),
          ];
        },
        target: {line: 2},
      });

      expect(outcome.isCommitted).toBe(false);
      expect(state.fixes).toHaveLength(3);
      expect([target, ...others].map((one) => one.outcome)).toEqual([
        'open',
        'open',
        'open',
      ]);
    });

    test('leaves a Major whose undo stood out of the last rerun a later failure forces', async () => {
      const other = broken();
      const minor = broken({
        id: 'prose-check#1',
        severity: 'Minor',
        source: PROSE_SOURCE,
      });
      const second = fixedEntry('review#2', BROKEN);
      const small = fixedEntry('prose-check#1', BROKEN);
      const {outcome, state, target} = await fixRound(scratch, KEPT, {
        harness: (root) =>
          git(root, 'diff', 'HEAD').includes('breaks') ?
            {exitCode: 1, stderr: 'a check\n', stdout: ''}
          : ok(),
        others: [other, minor],
        steps: (repositoryRoot) => {
          // The undo stands, and the other Major's fix still fails the step.
          const undone = edits(repositoryRoot, {
            entries: [undoneEntry('review#1'), second, small],
            files: {[BROKEN]: BREAKS, [KEPT]: ORIGINAL},
          });

          return [
            edits(repositoryRoot, {
              entries: [fixedEntry('review#1', KEPT), second, small],
              files: {[BROKEN]: BREAKS, [KEPT]: BREAKS},
            }),
            undone,
            undone,
            edits(repositoryRoot, {
              entries: [second],
              files: {[BROKEN]: FIXED},
            }),
          ];
        },
      });

      expect(outcome.isCommitted).toBe(true);
      expect(other.outcome).toBe('fixed');
      expect(target.outcome).toBe('open');
      expect(target.notes).toContain('cannot_fix: gate: it breaks a check');
      expect(state.tests.join('\n')).toContain(
        'without its smaller findings and the fix that failed a check'
      );
    });

    test('says that the last rerun left out an undone Major with the Minors', async () => {
      const others = [
        finding({file: KEPT, id: 'review#2', line: 30}),
        finding({file: KEPT, id: 'review#3', line: 20}),
        broken({
          id: 'prose-check#1',
          severity: 'Minor',
          source: PROSE_SOURCE,
        }),
      ];
      const first = fixedEntry('review#1', KEPT);
      const third = fixedEntry('review#3', KEPT);
      const minor = fixedEntry('prose-check#1', BROKEN);
      const {outcome, state, target} = await fixRound(scratch, KEPT, {
        harness: failsOnBreaks,
        others,
        steps: (repositoryRoot) => {
          commitLongFile(repositoryRoot);

          const breaking = {
            [BROKEN]: FIXED,
            [KEPT]: longFile({2: '// first', 20: '// breaks'}),
          };
          const undo = {[BROKEN]: FIXED, [KEPT]: longFile({2: '// first'})};

          return [
            edits(repositoryRoot, {
              entries: [first, fixedEntry('review#2', KEPT), third, minor],
              files: breaking,
            }),
            edits(repositoryRoot, {
              entries: [first, undoneEntry('review#2'), third, minor],
              files: undo,
            }),
            edits(repositoryRoot, {
              entries: [first, third, minor],
              files: breaking,
            }),
            edits(repositoryRoot, {
              entries: [first, undoneEntry('review#3'), minor],
              files: undo,
            }),
            edits(repositoryRoot, {
              entries: [first],
              files: {[KEPT]: longFile({2: '// first'})},
            }),
          ];
        },
        target: {line: 2},
      });

      expect(outcome.isCommitted).toBe(true);
      expect(target.outcome).toBe('fixed');
      expect(state.tests.join('\n')).toContain(
        'without its smaller findings and the fix that failed a check'
      );
    });
  }
);
