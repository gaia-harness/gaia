/** A fixer call stopped halfway: its edits are undone before the second try, and the verifier's own retry stays unspent. */
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {CallSpec} from '../model.js';
import {fixRound, writeResult} from './fix-round-repo.js';
import type {ScriptedCall} from './fix-world.js';
import {
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  write,
} from './gate-manifest-repo.js';

const FILE = 'app/a.ts';

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'fix-call-timeout-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const read = (root: string, file: string): string =>
  readFileSync(path.join(root, file), 'utf8');

/** Edits, deletes and adds files, as a call stopped halfway does. */
const leaveHalfDone = (root: string): void => {
  write(root, FILE, 'half');
  rmSync(path.join(root, 'app/b.ts'));
  write(root, 'app/stray.ts', 'half');
};

/** Commits an edit, as a fixer never should, and returns the commit. */
const commitAll = (root: string): string => {
  write(root, FILE, 'committed\n');
  git(root, 'commit', '-q', '--no-verify', '-am', 'fixer commit');

  return git(root, 'rev-parse', 'HEAD').trim();
};

const fixes =
  (root: string, text: string): ScriptedCall =>
  ({prompt}) => {
    write(root, FILE, text);
    writeResult(prompt, [FILE]);

    return undefined;
  };

describe(
  'a fixer call that ran out of time',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test('starts again on the tree the call began with, an earlier call’s edits included', async () => {
      const seen: string[] = [];

      // Stands in for the retry: the call stopped halfway, then its second try.
      const stoppedThenFixes =
        (root: string, text: string): ScriptedCall =>
        (spec: Omit<CallSpec, 'deadlineSeconds'>) => {
          leaveHalfDone(root);

          const prompt = spec.prepareRetry?.() ?? '';

          seen.push(
            read(root, FILE),
            git(root, 'status', '--porcelain').trim(),
            prompt.includes('every edit it made is undone') ? 'told' : (
              'not told'
            )
          );
          fixes(root, text)({...spec, prompt});

          return {isRetried: true};
        };
      let checks = 0;

      const {notes, outcome, root, specs} = await fixRound(scratch, FILE, {
        steps: (repository) => [
          stoppedThenFixes(repository, 'first\n'),
          stoppedThenFixes(repository, 'second\n'),
        ],
        // The first check refuses, so the second call goes on from the first.
        verifierErrors: (_root, argv) => {
          if (argv.includes('baseline')) return [];

          checks += 1;

          return checks === 1 ? [{detail: 'not yet', kind: 'x'}] : [];
        },
      });

      expect(seen).toEqual([
        'export {};\n',
        '',
        'not told',
        'first\n',
        `M ${FILE}`,
        'told',
      ]);
      expect(specs).toHaveLength(2);
      expect(outcome.isCommitted).toBe(true);
      expect(git(root, 'show', `HEAD:${FILE}`)).toBe('second\n');
      // Both calls left a file of one name; neither copy replaced the other.
      expect(
        readdirSync(path.join(scratch, 'audit/calls')).filter((entry) =>
          existsSync(path.join(scratch, 'audit/calls', entry, 'app/stray.ts'))
        )
      ).toHaveLength(2);
      // Published, so the folder, which can hold a security test's name, stays out.
      expect(notes).toEqual([expect.stringContaining('did not finish')]);
      expect(notes[0]).not.toContain('left-files');
      expect(read(root, 'app/b.ts')).toBe('export {};\n');
    });

    test('parks with every edit kept when a file it left cannot be moved', async () => {
      let root = '';
      const running = fixRound(scratch, FILE, {
        steps: (repository) => {
          root = repository;

          return [
            (spec: Omit<CallSpec, 'deadlineSeconds'>) => {
              leaveHalfDone(repository);
              // A file where the folder goes, so nothing can be moved there.
              write(scratch, `audit/calls/${spec.step}.left-files`, '');
              spec.prepareRetry?.();

              return {isRetried: true};
            },
          ];
        },
      });

      await expect(running).rejects.toMatchObject({verdict: 'parked'});
      expect(read(root, FILE)).toBe('half');
      expect(read(root, 'app/stray.ts')).toBe('half');
    });

    test('parks the run when a command it started may still be running', async () => {
      let root = '';
      let before = '';
      let calls = 0;
      let checks = 0;
      const running = fixRound(scratch, FILE, {
        steps: (repository) => {
          root = repository;
          before = git(repository, 'rev-parse', 'HEAD');

          return [
            () => {
              calls += 1;
              leaveHalfDone(repository);

              return {hasSurvivors: true, isOk: false, isTimedOut: true};
            },
          ];
        },
        verifierErrors: (_root, argv) => {
          if (!argv.includes('baseline')) checks += 1;

          return [];
        },
      });

      await expect(running).rejects.toMatchObject({
        isUnfinishedOnly: true,
        verdict: 'parked',
      });
      expect([calls, checks]).toEqual([1, 0]);
      expect(git(root, 'rev-parse', 'HEAD')).toBe(before);
      expect(existsSync(path.join(scratch, 'audit/gate-fix-1-1.log'))).toBe(
        false
      );
    });

    test('abandons the fix when a file it left cannot be removed', async () => {
      const {outcome, specs} = await fixRound(scratch, FILE, {
        steps: (repository) => [
          (spec: Omit<CallSpec, 'deadlineSeconds'>) => {
            // A reset leaves a nested repository where it is.
            write(repository, 'app/nested/file.ts', 'half');
            git(path.join(repository, 'app/nested'), 'init', '-q');
            git(
              path.join(repository, 'app/nested'),
              '-c',
              'user.name=t',
              '-c',
              'user.email=t@t',
              'commit',
              '-q',
              '--allow-empty',
              '-m',
              'nested'
            );
            spec.prepareRetry?.();

            return {isRetried: true};
          },
        ],
      });

      expect(specs).toHaveLength(1);
      expect(outcome).toMatchObject({
        abandoned: {
          shownReason: 'the edits of an unfinished call could not be undone',
        },
        isCommitted: false,
      });
    });

    test('twice abandons the fix, with no verifier retry and a clean tree', async () => {
      const {outcome, root, specs} = await fixRound(scratch, FILE, {
        steps: (repository) => [
          () => {
            leaveHalfDone(repository);
            // Staged, it is tracked, and a hard reset alone would delete it.
            git(repository, 'add', 'app/stray.ts');

            return {isOk: false, isRetried: true, isTimedOut: true};
          },
        ],
      });

      expect(specs).toHaveLength(1);
      expect(outcome).toMatchObject({
        abandoned: {
          shownReason:
            "the fixer ran out of time; the untracked files it left are in fix-1/left-files in the run's audit folder",
        },
        isCommitted: false,
      });
      expect(git(root, 'status', '--porcelain')).toBe('');
      expect(
        read(path.join(scratch, 'audit/fix-1/left-files'), 'app/stray.ts')
      ).toBe('half');
    });

    test.each<[string, (prompt: string) => ReturnType<ScriptedCall>, string]>([
      [
        'that committed first',
        () => ({isOk: false, isRetried: true, isTimedOut: true}),
        'the fixer ran out of time',
      ],
      [
        'that committed first and left a command running',
        () => ({hasSurvivors: true, isOk: false, isTimedOut: true}),
        'a command the fixer started may still be running',
      ],
      [
        'that finished after committing its own work',
        (prompt) => {
          writeResult(prompt, [FILE]);

          return undefined;
        },
        'one of its calls made a commit',
      ],
    ])(
      '%s parks the run, which names the commit and keeps it',
      async (_, answer, otherReason) => {
        let root = '';
        let stray = '';
        const failure: unknown = await fixRound(scratch, FILE, {
          steps: (repository) => [
            ({prompt}) => {
              root = repository;
              stray = commitAll(repository);

              return answer(prompt);
            },
          ],
        }).catch((error: unknown) => error);

        // Not unfinished only: the comment must not say that nothing blocks the merge.
        expect(failure).toMatchObject({
          isUnfinishedOnly: false,
          message: expect.stringContaining(stray.slice(0, 9)) as string,
          verdict: 'parked',
        });
        expect((failure as Error).message).toContain(otherReason);
        expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(stray);
      }
    );

    test('that moved the branch back parks the run, which names the commit it left', async () => {
      let left = '';
      let root = '';
      const failure: unknown = await fixRound(scratch, FILE, {
        steps: (repository) => {
          root = repository;
          left = commitAll(repository);

          return [
            () => {
              git(repository, 'reset', '-q', '--hard', 'HEAD~1');

              return {isOk: false, isRetried: true, isTimedOut: true};
            },
          ];
        },
      }).catch((error: unknown) => error);

      expect(failure).toMatchObject({
        message: expect.stringContaining(
          `moved the branch back from ${left.slice(0, 9)}`
        ) as string,
        verdict: 'parked',
      });
      expect((failure as Error).message).not.toMatch(/no review|drop it/);
      expect(git(root, 'rev-parse', 'HEAD').trim()).not.toBe(left);
    });
  }
);
