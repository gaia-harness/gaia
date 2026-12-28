/** Every way the driver takes an untracked file out of the checkout, on a real repository. */
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {FixAbandoned} from '../fix-abandoned.js';
import {resetAfterFix} from '../fix-reset.js';
import type {FixSession} from '../fix-session.js';
import {declaredPaths, restoreFromTree, workingTreeId} from '../fix-session.js';
import {
  moveFilesAside,
  setAsideNote,
  setAsideStrayFiles,
  snapshotTree,
} from '../tree-check.js';
import {callEditor} from '../undo-work.js';
import {git, setAsideCopies, setup, write} from './gate-manifest-repo.js';

// Each test starts many git processes, slow under a full parallel run.
vi.setConfig({testTimeout: 30_000});

let root = '';
let scratch = '';
let session: FixSession;

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'set-aside-'));
  ({session} = setup(scratch));
  session.round = 1;
  ({root} = session.context);
  write(root, '.gitignore', '.env\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'ignore');
  write(root, '.env', 'mine');
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

// Lets `change` happen in the checkout, then takes out what it left.
type TakeOut = (change: () => void) => Promise<void>;

const callers: [string, TakeOut][] = [
  [
    'the reset after an ended fix',
    async (change) => {
      change();

      const ended = new FixAbandoned('raw', 'it ended');
      const ending = resetAfterFix(session, ended);

      if (ending !== ended) throw ending;
    },
  ],
  [
    'the undo of an unfinished call',
    async (change) => {
      await callEditor(
        {
          ...session.context,
          call: async (spec) => {
            change();
            spec.prepareRetry?.();

            return {isOk: true} as Awaited<
              ReturnType<typeof session.context.call>
            >;
          },
        },
        {
          kind: 'fixer',
          label: 'Fix',
          model: 'sonnet',
          prompt: '',
          step: 'fixer-1-1',
          tools: '',
        },
        {
          folder: session.folder,
          isSecurityWork: false,
          reportFile: session.resultFile,
          title: 'fixer',
        }
      );
    },
  ],
  [
    'a put-back to an earlier tree',
    async (change) => {
      const before = workingTreeId(session, 'before');

      change();
      restoreFromTree(
        session,
        before,
        git(root, 'ls-files', '--others', '--exclude-standard')
          .split('\n')
          .filter((file) => file !== '')
      );
      git(root, 'checkout', '-q', '--', '.');
    },
  ],
  [
    'a read-only call',
    async (change) => {
      const context = {
        ...session.context,
        children: new Set<number>(),
        mayNameFiles: () => true,
        readOnlySettingsFile: '',
        writeSettingsFile: '',
      };
      const before = snapshotTree(context.effects, root);

      change();
      setAsideStrayFiles(context, {before, step: 'judge-1'});
      // A changed tracked file parks the run, which leaves it all in place.
      git(root, 'checkout', '-q', '--', '.');
    },
  ],
];

const setAsideFolder = (): string => path.join(scratch, 'audit/set-aside');

const events = (): string =>
  readFileSync(path.join(scratch, 'audit/events.jsonl'), 'utf8');

describe.each(callers)('%s', (_name, takeOut) => {
  test('moves a saved file into the audit folder and lists it', async () => {
    await takeOut(() => {
      write(root, 'docs/my notes.txt', 'mine');
    });

    expect(git(root, 'status', '--porcelain')).toBe('');
    expect(setAsideCopies(scratch, 'docs/my notes.txt')).toEqual(['mine']);
    expect(events()).toContain('"files":["docs/my notes.txt"]');
    expect(setAsideNote(session.context)).toContain('`set-aside`');
  });

  test('leaves a file HEAD ignores where it is when a `.gitignore` edit shows it', async () => {
    await takeOut(() => {
      write(root, '.gitignore', '');
    });

    expect(readFileSync(path.join(root, '.env'), 'utf8')).toBe('mine');
    expect(git(root, 'status', '--porcelain')).toBe('');
    expect(existsSync(setAsideFolder())).toBe(false);
    expect(setAsideNote(session.context)).toBeUndefined();
  });

  test('keeps both copies of a file it moves twice', async () => {
    await takeOut(() => {
      write(root, 'notes.txt', 'first');
    });
    await takeOut(() => {
      write(root, 'notes.txt', 'second');
    });

    expect(setAsideCopies(scratch, 'notes.txt')).toEqual(['first', 'second']);
  });

  test('stops the run on a file that cannot be moved, with the others moved', async () => {
    session.context.effects = {
      ...realEffects,
      run: (command, args, options) =>
        command === 'mv' && args[0]?.endsWith('a-stuck.txt') === true ?
          {exitCode: 1, stderr: '', stdout: ''}
        : realEffects.run(command, args, options),
    };

    await expect(
      takeOut(() => {
        write(root, 'a-stuck.txt', 'mine');
        write(root, 'b.txt', 'mine');
      })
    ).rejects.toMatchObject({
      isCheckoutKept: true,
      message: expect.stringContaining(
        'a-stuck.txt could not be moved'
      ) as string,
      verdict: 'parked',
    });
    expect(readFileSync(path.join(root, 'a-stuck.txt'), 'utf8')).toBe('mine');
    expect(setAsideCopies(scratch, 'b.txt')).toEqual(['mine']);
    expect(events()).toMatch(/"files":\["b\.txt"\].*"left":\["a-stuck\.txt"\]/);
  });
});

test('moves a file while another git holds the index and a `post-checkout` hook fails, by the rules of a nested `.gitignore`', () => {
  write(root, 'app/.gitignore', 'local.txt\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'nested');
  write(root, '.git/hooks/post-checkout', '#!/bin/sh\nexit 1\n');
  chmodSync(path.join(root, '.git/hooks/post-checkout'), 0o755);
  write(root, '.git/index.lock', '');
  write(root, 'app/local.txt', 'mine');
  write(root, 'notes.txt', 'mine');
  moveFilesAside(session.context, {
    files: ['app/local.txt', 'notes.txt'],
    isFileNamed: true,
    step: 'fix-1',
  });

  expect(setAsideCopies(scratch, 'notes.txt')).toEqual(['mine']);
  expect(existsSync(path.join(root, 'app/local.txt'))).toBe(true);
});

test('a declared file that HEAD ignores leaves the fix with the `.gitignore` edit that showed it', () => {
  write(root, '.gitignore', '');
  session.securityPaths = ['.env', '.gitignore'];
  restoreFromTree(session, 'HEAD', ['.env', '.gitignore']);

  expect(declaredPaths(session)).toEqual(['.gitignore']);
  expect(readFileSync(path.join(root, '.env'), 'utf8')).toBe('mine');

  // One made again after a move is the fix's own.
  write(root, 'made.ts', 'one');
  session.securityPaths = ['made.ts'];
  restoreFromTree(session, 'HEAD', ['made.ts']);
  expect(declaredPaths(session)).toEqual([]);
  write(root, 'made.ts', 'two');
  expect(declaredPaths(session)).toEqual(['made.ts']);
});

test('a put-back keeps a copy of an untracked file saved again since the tree was made', () => {
  write(root, 'notes.md', 'first');

  const before = workingTreeId(session, 'before');

  write(root, 'notes.md', 'second');
  restoreFromTree(session, before, ['notes.md']);

  expect(readFileSync(path.join(root, 'notes.md'), 'utf8')).toBe('first');
  expect(setAsideCopies(scratch, 'notes.md')).toEqual(['second']);
});

test('once a fix declared security behaviors, a later one names no file that cannot be moved', () => {
  write(
    root,
    'result.json',
    JSON.stringify({security_behaviors: [{behavior: 'rule', kind: 'access'}]})
  );
  declaredPaths({...session, resultFile: path.join(root, 'result.json')});
  session.context.effects = {
    ...realEffects,
    run: (command, args, options) =>
      command === 'mv' ?
        {exitCode: 1, stderr: '', stdout: ''}
      : realEffects.run(command, args, options),
  };
  write(root, 'owner-access.tmp.ts', 'mine');

  expect(() => {
    restoreFromTree(session, 'HEAD', ['owner-access.tmp.ts']);
  }).toThrow('an untracked file (recorded locally) could not be moved');
});

test('a file that is gone before its move does not count as one that could not be moved', () => {
  write(root, 'kept.txt', 'kept');
  moveFilesAside(session.context, {
    files: ['gone.swp', 'kept.txt'],
    isFileNamed: true,
    step: 'fix-1',
  });

  expect(setAsideCopies(scratch, 'kept.txt')).toEqual(['kept']);
});

// Each of these removes the driver's own temporary or report file or the CLI
// bundle's intermediates, puts tracked files back, or is the `mv` of
// `moveFilesAside` itself.
const REMOVALS = {
  'bundle-check.ts': 1,
  'commit-checks.ts': 1,
  'fix-commit.ts': 1,
  'fix-push.ts': 1,
  'fix-reset.ts': 1,
  'index.ts': 1,
  'isolation.ts': 1,
  'pr-review.ts': 1,
  'preexisting-check.ts': 2,
  'specialist-question.ts': 1,
  'tree-check.ts': 2,
  'undo-work.ts': 1,
  'worthiness.ts': 1,
};

test('no other code of the driver removes a file: a new removal goes through `moveFilesAside`', () => {
  const folder = path.resolve(import.meta.dirname, '..');
  const removals = readdirSync(folder, {encoding: 'utf8', recursive: true})
    .filter((file) => file.endsWith('.ts') && !file.startsWith('__tests__'))
    .map((file): [string, number] => [
      file,
      readFileSync(path.join(folder, file), 'utf8').match(
        /'(?:--hard|-delete|mv|rm|rmdir|unlink)'|'clean',\s*'-|\brm -|\b(?:rename|rm|rmdir|unlink)(?:Sync)?\(/g
      )?.length ?? 0,
    ])
    .filter(([, count]) => count > 0);

  expect(Object.fromEntries(removals)).toEqual(REMOVALS);
});
