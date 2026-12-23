/**
 * Strategy: stand up a real (empty) git repo so
 * `git rev-parse --show-toplevel` resolves the sandbox root, then inject a
 * fake `CommandRunner` that returns canned `SpawnSyncReturns<string>` values
 * keyed off argv. Each test asserts the handler's exit code and the exact
 * sequence of git/gh invocations the fake observed.
 */
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {execFileSync, spawnSync} from 'node:child_process';
import type {SpawnSyncReturns} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {resolveRepoRootFromImportMeta} from '../util/repo-root-fixture.js';
import {run} from './chain.js';
import type {CommandRunner} from './util/branch.js';

type Sandbox = {
  cleanup: () => void;
  root: string;
};

const setupSandbox = (): Sandbox => {
  const root = mkdtempSync(path.join(tmpdir(), 'gaia-wiki-chain-'));
  execFileSync('git', ['init', '-q'], {cwd: root});
  mkdirSync(path.join(root, 'wiki'), {recursive: true});
  writeFileSync(path.join(root, 'wiki', 'log.md'), '---\n---\n', 'utf8');

  return {
    cleanup: () => {
      rmSync(root, {force: true, recursive: true});
    },
    root,
  };
};

const captureStdio = (): {
  errors: string[];
  outputs: string[];
  restore: () => void;
} => {
  const outputs: string[] = [];
  const errors: string[] = [];
  const stdoutSpy = vi
    .spyOn(process.stdout, 'write')
    .mockImplementation((chunk: unknown) => {
      outputs.push(typeof chunk === 'string' ? chunk : String(chunk));

      return true;
    });
  const stderrSpy = vi
    .spyOn(process.stderr, 'write')
    .mockImplementation((chunk: unknown) => {
      errors.push(typeof chunk === 'string' ? chunk : String(chunk));

      return true;
    });

  return {
    errors,
    outputs,
    restore: () => {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    },
  };
};

type RecordedCall = {
  args: string[];
  command: string;
};

const okResult = (stdout = ''): SpawnSyncReturns<string> => ({
  output: ['', stdout, ''] as never,
  pid: 0,
  signal: null,
  status: 0,
  stderr: '',
  stdout,
});

const failResult = (
  status: number,
  stderr: string
): SpawnSyncReturns<string> => ({
  output: ['', '', stderr] as never,
  pid: 0,
  signal: null,
  status,
  stderr,
  stdout: '',
});

const matches = (
  argv: readonly string[],
  command: string,
  observed: readonly string[]
): boolean => {
  const target = [command, ...argv];
  const seen = [command, ...observed];

  return (
    target.length === seen.length &&
    target.every((token, index) => token === seen[index])
  );
};

const PR_URL = 'https://github.com/gaia/example/pull/42';

const buildRunner =
  (
    scripted: {
      argv: readonly string[];
      result: SpawnSyncReturns<string>;
    }[],
    recorded: RecordedCall[]
  ): CommandRunner =>
  (command, args) => {
    recorded.push({args: [...args], command});
    const match = scripted.find((entry) => matches(entry.argv, command, args));

    if (match !== undefined) return match.result;

    // A land opens its pull request with `gh pr create`, which prints the URL
    // the review check reads the number from.
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      return okResult(`${PR_URL}\n`);
    }

    return okResult('');
  };

const gitCalls = (recorded: RecordedCall[]): RecordedCall[] =>
  recorded.filter((entry) => entry.command === 'git');

const ghCalls = (recorded: RecordedCall[]): RecordedCall[] =>
  recorded.filter((entry) => entry.command === 'gh');

const USAGE_SCRIPT = '.gaia/scripts/usage.sh';

// A fixed clock: 05:32 UTC on 2026-05-07, the timestamp `begin` mints and an
// in-place `commit` stamps.
const NOW = new Date('2026-05-07T05:32:00Z');
const NOW_SUBJECT = 'wiki: 2026-05-07 05:32 UTC';

const recordCalls = (recorded: RecordedCall[]): RecordedCall[] =>
  recorded.filter(
    (entry) => entry.command === 'bash' && entry.args[0] === USAGE_SCRIPT
  );

const cachePathOf = (root: string): string =>
  path.join(root, '.gaia', 'local', 'cache', 'shared', 'update-check.json');

const seedCache = (root: string): string => {
  mkdirSync(path.dirname(cachePathOf(root)), {recursive: true});
  const seeded = JSON.stringify({
    checkedAt: 1_700_000_000,
    wikiDriftCount: 31,
  });
  writeFileSync(cachePathOf(root), seeded, 'utf8');

  return seeded;
};

const wikiOnlyStatus = {
  argv: ['status', '--porcelain=v1', '-z', '-uall'],
  result: okResult(' M wiki/log.md\0'),
};

const finishLanding = (cwd: string, runner: CommandRunner): number =>
  run(['finish'], {
    cwd,
    runner,
  });

const statusCalls = (recorded: RecordedCall[]): RecordedCall[] =>
  ghCalls(recorded).filter(
    (entry) =>
      entry.args[0] === 'api' &&
      entry.args.some((token) => token.includes('/statuses/'))
  );

const mergeCalls = (recorded: RecordedCall[]): RecordedCall[] =>
  ghCalls(recorded).filter(
    (entry) => entry.args[0] === 'pr' && entry.args[1] === 'merge'
  );

const gateArgv = (root: string, pr: string): string[] => [
  '.gaia/scripts/pr-review-gate.sh',
  'check',
  '--root',
  root,
  '--pr',
  pr,
  '--out-of-scope',
];
const gateCalls = (recorded: RecordedCall[]): RecordedCall[] =>
  recorded.filter(
    (entry) =>
      entry.command === 'bash' &&
      entry.args[0] === '.gaia/scripts/pr-review-gate.sh'
  );
// The out-of-scope stamp's first call. These cases script no PR record, so a
// stamp that ran ahead of the review gate would refuse right here, before any
// status post or ready flip; seeing no such read is what proves it never began.
const stampBeganCalls = (recorded: RecordedCall[]): RecordedCall[] =>
  ghCalls(recorded).filter(
    (entry) =>
      entry.args[0] === 'pr' &&
      entry.args[1] === 'view' &&
      entry.args.includes('files,headRefOid,baseRefName')
  );
const refusedBeforeMerge = (recorded: RecordedCall[]): boolean =>
  mergeCalls(recorded).length === 0 &&
  statusCalls(recorded).length === 0 &&
  stampBeganCalls(recorded).length === 0 &&
  !ghCalls(recorded).some(
    (entry) => entry.args[0] === 'pr' && entry.args[1] === 'ready'
  );

describe('wiki chain', () => {
  let sandbox: Sandbox;
  let stdio: ReturnType<typeof captureStdio>;

  beforeEach(() => {
    stdio = captureStdio();
  });

  afterEach(() => {
    stdio.restore();
    sandbox.cleanup();
    vi.restoreAllMocks();
  });

  describe('begin', () => {
    test('on a feature branch: no-op, exit 0, no branch cut', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(
        [
          {
            argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
            result: okResult('feature/x\n'),
          },
        ],
        recorded
      );

      const exit = run(['begin'], {cwd: sandbox.root, runner});
      expect(exit).toBe(0);
      expect(stdio.outputs.join('')).toContain(
        'chain begin: in-place on feature/x'
      );
      expect(recorded.find((c) => c.args[0] === 'checkout')).toBeUndefined();
    });

    test.each(
      Array.of<{
        args: string[];
        error: string;
        name: string;
        scripted: Parameters<typeof buildRunner>[0];
      }>(
        {
          args: ['begin'],
          error:
            'refusing to start a wiki run on main; run /gaia-wiki, which isolates the run',
          name: 'on main: exit 1, no branch cut, names the isolating command',
          scripted: [
            {
              argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
              result: okResult('main\n'),
            },
          ],
        },
        {
          args: ['begin', '--branch-aware'],
          error: 'unknown flag: --branch-aware',
          name: 'rejects the retired --branch-aware flag rather than cutting a branch',
          scripted: [],
        },
        {
          args: ['begin'],
          error: 'refusing to start a wiki run on main',
          name: 'treats master like main',
          scripted: [
            {
              argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
              result: okResult('master\n'),
            },
          ],
        },
        {
          args: ['begin', '--bogus'],
          error: 'unknown flag',
          name: 'rejects unknown flag',
          scripted: [],
        }
      ).map((row) => [row.name, row] as const)
    )('%s', (_name, {args, error, scripted}) => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(scripted, recorded);

      const exit = run(args, {cwd: sandbox.root, runner});
      expect(exit).toBe(1);
      expect(stdio.errors.join('')).toContain(error);
      expect(recorded.find((c) => c.args[0] === 'checkout')).toBeUndefined();
    });
  });

  describe('commit', () => {
    test('with only wiki changes: add + commit, exit 0', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(
        [
          {
            argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
            result: okResult('feature/x\n'),
          },
          {
            argv: ['status', '--porcelain=v1', '-z', '-uall'],
            result: okResult(' M wiki/log.md\0?? wiki/meta/lint-report.md\0'),
          },
        ],
        recorded
      );

      const exit = run(['commit'], {
        cwd: sandbox.root,
        now: NOW,
        runner,
      });
      expect(exit).toBe(0);
      expect(stdio.outputs.join('')).toContain(`chain commit: ${NOW_SUBJECT}`);
      const verbs = gitCalls(recorded);
      expect(verbs.at(-2)).toMatchObject({
        args: ['add', 'wiki'],
        command: 'git',
      });
      expect(verbs.at(-1)).toMatchObject({
        args: ['commit', '-m', NOW_SUBJECT],
        command: 'git',
      });
      expect(ghCalls(recorded)).toHaveLength(0);
    });

    test('with no wiki changes: graceful no-op, exit 0', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(
        [
          {
            argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
            result: okResult('feature/x\n'),
          },
          {
            argv: ['status', '--porcelain=v1', '-z', '-uall'],
            result: okResult(''),
          },
        ],
        recorded
      );

      const exit = run(['commit'], {
        cwd: sandbox.root,
        now: NOW,
        runner,
      });
      expect(exit).toBe(0);
      expect(stdio.outputs.join('')).toContain(
        'chain commit: nothing to commit'
      );
      expect(recorded.find((c) => c.args[0] === 'commit')).toBeUndefined();
    });

    test('rejects any argument: exit 1, no commit', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const runner = buildRunner([], recorded);
      const exit = run(['commit', '--label', 'wiki: x'], {
        cwd: sandbox.root,
        runner,
      });
      expect(exit).toBe(1);
      expect(stdio.errors.join('')).toContain('commit takes no arguments');
      expect(recorded).toHaveLength(0);
    });

    test('on a wiki branch: the subject carries the branch timestamp, not the clock', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(
        [
          {
            argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
            result: okResult('wiki/2026-05-06-2359\n'),
          },
          wikiOnlyStatus,
        ],
        recorded
      );

      const exit = run(['commit'], {cwd: sandbox.root, now: NOW, runner});
      expect(exit).toBe(0);
      expect(gitCalls(recorded).at(-1)).toMatchObject({
        args: ['commit', '-m', 'wiki: 2026-05-06 23:59 UTC'],
        command: 'git',
      });
    });

    test('commit failure unstages wiki and exits 2', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(
        [
          {
            argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
            result: okResult('feature/x\n'),
          },
          {
            argv: ['status', '--porcelain=v1', '-z', '-uall'],
            result: okResult(' M wiki/log.md\0'),
          },
          {argv: ['add', 'wiki'], result: okResult('')},
          {
            argv: ['commit', '-m', NOW_SUBJECT],
            result: failResult(1, 'nothing to commit'),
          },
        ],
        recorded
      );

      const exit = run(['commit'], {
        cwd: sandbox.root,
        now: NOW,
        runner,
      });
      expect(exit).toBe(2);
      expect(gitCalls(recorded)).toContainEqual({
        args: ['reset', 'HEAD', '--', 'wiki'],
        command: 'git',
      });
    });

    test('a successful commit sets checkedAt to 0 and keeps wikiDriftCount', () => {
      sandbox = setupSandbox();
      seedCache(sandbox.root);
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(
        [
          {
            argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
            result: okResult('feature/x\n'),
          },
          wikiOnlyStatus,
        ],
        recorded
      );

      const exit = run(['commit'], {
        cwd: sandbox.root,
        now: NOW,
        runner,
      });
      expect(exit).toBe(0);
      expect(gitCalls(recorded)).toContainEqual({
        args: ['commit', '-m', NOW_SUBJECT],
        command: 'git',
      });
      expect(
        JSON.parse(readFileSync(cachePathOf(sandbox.root), 'utf8'))
      ).toEqual({checkedAt: 0, wikiDriftCount: 31});
    });

    test.each(
      Array.of<{
        error: string;
        exit: number;
        name: string;
        scripted: Parameters<typeof buildRunner>[0];
      }>(
        {
          error: 'non-wiki changes',
          exit: 1,
          name: 'with non-wiki changes: exit 1, no commit',
          scripted: [
            {
              argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
              result: okResult('feature/x\n'),
            },
            {
              argv: ['status', '--porcelain=v1', '-z', '-uall'],
              result: okResult(' M app/foo.ts\0 M wiki/log.md\0'),
            },
          ],
        },
        ...['main', 'master'].map((protectedBranch) => ({
          error: `chain commit: refusing to commit on ${protectedBranch}; run /gaia-wiki, which isolates the run on its own wiki branch, or switch to a non-protected branch`,
          exit: 1,
          name: `on ${protectedBranch}: refuses, records no add or commit, leaves the cache untouched`,
          scripted: [
            {
              argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
              result: okResult(`${protectedBranch}\n`),
            },
            wikiOnlyStatus,
          ],
        })),
        {
          error: 'fatal: not a git repository',
          exit: 2,
          name: 'a branch read failure exits 2 and commits nothing',
          scripted: [
            {
              argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
              result: failResult(128, 'fatal: not a git repository'),
            },
            wikiOnlyStatus,
          ],
        }
      ).map((row) => [row.name, row] as const)
    )('%s', (_name, {error, exit: expectedExit, scripted}) => {
      sandbox = setupSandbox();
      const seeded = seedCache(sandbox.root);
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(scripted, recorded);

      const exit = run(['commit'], {cwd: sandbox.root, now: NOW, runner});
      expect(exit).toBe(expectedExit);
      expect(stdio.errors.join('')).toContain(error);
      expect(recorded.find((c) => c.args[0] === 'add')).toBeUndefined();
      expect(recorded.find((c) => c.args[0] === 'commit')).toBeUndefined();
      expect(readFileSync(cachePathOf(sandbox.root), 'utf8')).toBe(seeded);
    });

    test.each(
      Array.of<{
        absentVerbs: string[];
        exit: number;
        name: string;
        outputs: string[];
        presentCalls: RecordedCall[];
        scripted: Parameters<typeof buildRunner>[0];
      }>(
        {
          absentVerbs: ['commit'],
          exit: 1,
          name: 'the non-wiki refusal leaves the cache untouched',
          outputs: [],
          presentCalls: [],
          scripted: [
            {
              argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
              result: okResult('feature/x\n'),
            },
            {
              argv: ['status', '--porcelain=v1', '-z', '-uall'],
              result: okResult(' M app/foo.ts\0 M wiki/log.md\0'),
            },
          ],
        },
        {
          absentVerbs: ['commit'],
          exit: 0,
          name: 'the nothing-to-commit no-op leaves the cache untouched',
          outputs: ['chain commit: nothing to commit'],
          presentCalls: [],
          scripted: [
            {
              argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
              result: okResult('feature/x\n'),
            },
            {
              argv: ['status', '--porcelain=v1', '-z', '-uall'],
              result: okResult(''),
            },
          ],
        },
        {
          absentVerbs: [],
          exit: 2,
          name: 'a failed git commit leaves the cache untouched and unstages wiki',
          outputs: [],
          presentCalls: [
            {args: ['reset', 'HEAD', '--', 'wiki'], command: 'git'},
          ],
          scripted: [
            {
              argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
              result: okResult('feature/x\n'),
            },
            wikiOnlyStatus,
            {
              argv: ['commit', '-m', NOW_SUBJECT],
              result: failResult(1, 'hook rejected'),
            },
          ],
        }
      ).map((row) => [row.name, row] as const)
    )(
      '%s',
      (
        _name,
        {absentVerbs, exit: expectedExit, outputs, presentCalls, scripted}
      ) => {
        sandbox = setupSandbox();
        const seeded = seedCache(sandbox.root);
        const recorded: RecordedCall[] = [];
        const runner = buildRunner(scripted, recorded);

        const exit = run(['commit'], {cwd: sandbox.root, now: NOW, runner});
        expect(exit).toBe(expectedExit);

        for (const output of outputs) {
          expect(stdio.outputs.join('')).toContain(output);
        }

        for (const verb of absentVerbs) {
          expect(recorded.find((c) => c.args[0] === verb)).toBeUndefined();
        }

        for (const call of presentCalls) {
          expect(gitCalls(recorded)).toContainEqual(call);
        }

        expect(readFileSync(cachePathOf(sandbox.root), 'utf8')).toBe(seeded);
      }
    );
  });

  describe('finish', () => {
    test.each(
      Array.of<{branch: string; name: string; outputs: string[]}>(
        {
          branch: 'wiki/docs-cleanup',
          name: 'on a hand-named wiki/<slug> branch: stays in place, no push or gh call',
          outputs: [
            'chain finish: in-place commits remain on wiki/docs-cleanup',
          ],
        },
        {
          branch: 'feature/x',
          name: 'on a non-chain branch: no-op, exit 0, no PR',
          outputs: ['chain finish: in-place commits remain on feature/x'],
        },
        {
          branch: 'wiki-sync/2026-05-07-bbbbbbb',
          name: 'on a wiki-sync/ branch: treated as hand-named, no PR opened',
          outputs: [],
        }
      ).map((row) => [row.name, row] as const)
    )('%s', (_name, {branch, outputs}) => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(
        [
          {
            argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
            result: okResult(`${branch}\n`),
          },
        ],
        recorded
      );

      const exit = run(['finish'], {cwd: sandbox.root, runner});
      expect(exit).toBe(0);

      for (const output of outputs) {
        expect(stdio.outputs.join('')).toContain(output);
      }

      expect(ghCalls(recorded)).toHaveLength(0);
      expect(recorded.find((c) => c.args[0] === 'push')).toBeUndefined();
    });

    test('on a chain branch: push + PR + auto-merge, then stays on the branch without waiting or cleaning up', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(
        [
          {
            argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
            result: okResult('wiki/2026-05-07-0532\n'),
          },
          {
            argv: ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
            result: okResult('origin/main\n'),
          },
          {
            argv: ['rev-list', '--count', 'origin/main..HEAD'],
            result: okResult('3\n'),
          },
          {
            argv: ['rev-parse', 'HEAD'],
            result: okResult('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n'),
          },
          {
            argv: [
              'pr',
              'view',
              'wiki/2026-05-07-0532',
              '--json',
              'files,headRefOid,baseRefName',
            ],
            result: okResult(
              JSON.stringify({
                baseRefName: 'main',
                files: [{path: 'wiki/log.md'}],
                headRefOid: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
              })
            ),
          },
        ],
        recorded
      );

      const exit = run(['finish'], {
        cwd: sandbox.root,
        runner,
      });
      expect(exit).toBe(0);
      expect(stdio.outputs.join('')).toContain(
        'for wiki/2026-05-07-0532; auto-merge queued, merge not yet confirmed'
      );

      const ordered = recorded.map((c) => [c.command, ...c.args].join(' '));
      const pushIndex = ordered.findIndex((c) =>
        c.startsWith('git push -u origin wiki/2026-05-07-0532')
      );
      const prCreateIndex = ordered.findIndex((c) =>
        c.startsWith('gh pr create')
      );
      const prMergeIndex = ordered.indexOf(
        'gh pr merge --squash --auto --delete-branch --match-head-commit bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
      );
      expect(pushIndex).toBeGreaterThanOrEqual(0);
      expect(prCreateIndex).toBeGreaterThan(pushIndex);
      expect(prMergeIndex).toBeGreaterThan(prCreateIndex);
      // The merge wait and the local cleanup belong to the work lifecycle.
      expect(
        ghCalls(recorded).some(
          (c) =>
            c.args[0] === 'pr' &&
            c.args[1] === 'view' &&
            c.args.includes('state')
        )
      ).toBe(false);
      expect(recorded.find((c) => c.args[0] === 'checkout')).toBeUndefined();
      expect(recorded.find((c) => c.args[0] === 'pull')).toBeUndefined();
      expect(recorded.find((c) => c.args[0] === 'branch')).toBeUndefined();
    });

    describe('the PR review gate before auto-merge', () => {
      const chainBranch = 'wiki/2026-05-07-0532';
      const branchScript = [
        {
          argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
          result: okResult(`${chainBranch}\n`),
        },
        {
          argv: ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
          result: okResult('origin/main\n'),
        },
        {
          argv: ['rev-list', '--count', 'origin/main..HEAD'],
          result: okResult('3\n'),
        },
      ];
      test('an incomplete review prints the gate line, exits non-zero, and runs no ready, stamp or merge', () => {
        sandbox = setupSandbox();
        const recorded: RecordedCall[] = [];
        const runner = buildRunner(
          [
            ...branchScript,
            {
              argv: gateArgv(realpathSync(sandbox.root), '42'),
              result: {
                ...okResult('PR review: no review record.\n'),
                status: 1,
              },
            },
          ],
          recorded
        );

        const exit = finishLanding(sandbox.root, runner);

        expect(exit).toBe(1);
        expect(stdio.errors.join('')).toContain('PR review: no review record.');
        expect(gateCalls(recorded)).toHaveLength(1);
        expect(refusedBeforeMerge(recorded)).toBe(true);
      });

      test('a gate that could not run prints the could-not-be-checked line and queues no merge', () => {
        sandbox = setupSandbox();
        const recorded: RecordedCall[] = [];
        const runner = buildRunner(
          [
            ...branchScript,
            {
              argv: gateArgv(realpathSync(sandbox.root), '42'),
              result: failResult(2, 'jq missing'),
            },
          ],
          recorded
        );

        const exit = finishLanding(sandbox.root, runner);

        expect(exit).toBe(2);
        expect(stdio.errors.join('')).toContain(
          'PR review: could not be checked on PR #42 (jq missing).'
        );
        expect(refusedBeforeMerge(recorded)).toBe(true);
      });

      test('a created pull request on a host outside github.com is read back by number and reaches the gate', () => {
        sandbox = setupSandbox();
        const recorded: RecordedCall[] = [];
        const inner = buildRunner(
          [
            ...branchScript,
            {
              argv: gateArgv(realpathSync(sandbox.root), '42'),
              result: {...okResult('PR review: incomplete.\n'), status: 1},
            },
          ],
          recorded
        );
        let viewCount = 0;

        const runner: CommandRunner = (command, args, options) => {
          if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
            viewCount += 1;
            recorded.push({args: [...args], command});

            return viewCount === 1 ?
                okResult('')
              : okResult(
                  JSON.stringify({
                    number: 42,
                    state: 'OPEN',
                    url: 'https://ghe.example.com/gaia/example/pull/42',
                  })
                );
          }

          if (command === 'gh' && args[0] === 'pr' && args[1] === 'create') {
            recorded.push({args: [...args], command});

            return okResult('https://ghe.example.com/gaia/example/pull/42\n');
          }

          return inner(command, args, options);
        };

        const exit = finishLanding(sandbox.root, runner);

        expect(exit).toBe(1);
        expect(gateCalls(recorded)).toHaveLength(1);
        expect(stdio.errors.join('')).not.toContain(
          'could not read the pull request number'
        );
      });

      test('an already open pull request is reused: no gh pr create, and the gate runs with its number', () => {
        sandbox = setupSandbox();
        const recorded: RecordedCall[] = [];
        const runner = buildRunner(
          [
            ...branchScript,
            {
              argv: ['pr', 'view', chainBranch, '--json', 'number,url,state'],
              result: okResult(
                JSON.stringify({
                  number: 77,
                  state: 'OPEN',
                  url: 'https://github.com/gaia/example/pull/77',
                })
              ),
            },
            {
              argv: gateArgv(realpathSync(sandbox.root), '77'),
              result: {...okResult('PR review: incomplete.\n'), status: 1},
            },
          ],
          recorded
        );

        const exit = finishLanding(sandbox.root, runner);

        expect(exit).not.toBe(0);
        expect(
          ghCalls(recorded).some(
            (entry) => entry.args[0] === 'pr' && entry.args[1] === 'create'
          )
        ).toBe(false);
        expect(gateCalls(recorded)).toHaveLength(1);
        expect(gateCalls(recorded)[0]?.args[5]).toBe('77');
        expect(refusedBeforeMerge(recorded)).toBe(true);
      });
    });

    test.each(
      Array.of<{
        absentVerbs: string[];
        branch: string;
        name: string;
        output: string;
        presentCalls: RecordedCall[];
        status: string;
      }>(
        {
          absentVerbs: [],
          branch: 'wiki/2026-05-07-0533',
          name: 'on a chain branch with no commits ahead: drop empty branch, no PR',
          output: 'removed empty branch wiki/2026-05-07-0533',
          presentCalls: [
            {args: ['checkout', 'main'], command: 'git'},
            {args: ['branch', '-D', 'wiki/2026-05-07-0533'], command: 'git'},
          ],
          status: '',
        },
        {
          absentVerbs: ['checkout', 'branch'],
          branch: 'wiki/2026-05-07-0535',
          name: 'empty chain branch with a dirty tree: left in place, no delete',
          output: 'has uncommitted changes and no commits',
          presentCalls: [],
          status: ' M wiki/log.md\0',
        }
      ).map((row) => [row.name, row] as const)
    )('%s', (_name, {absentVerbs, branch, output, presentCalls, status}) => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(
        [
          {
            argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
            result: okResult(`${branch}\n`),
          },
          {
            argv: ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
            result: okResult('origin/main\n'),
          },
          {
            argv: ['rev-list', '--count', 'origin/main..HEAD'],
            result: okResult('0\n'),
          },
          {
            argv: ['status', '--porcelain=v1', '-z', '-uall'],
            result: okResult(status),
          },
        ],
        recorded
      );

      const exit = run(['finish'], {cwd: sandbox.root, runner});
      expect(exit).toBe(0);
      expect(stdio.outputs.join('')).toContain(output);

      for (const verb of absentVerbs) {
        expect(recorded.find((c) => c.args[0] === verb)).toBeUndefined();
      }

      for (const call of presentCalls) {
        expect(gitCalls(recorded)).toContainEqual(call);
      }

      expect(ghCalls(recorded)).toHaveLength(0);
    });

    test('empty chain branch in a linked worktree: no checkout or delete, left to the caller', () => {
      sandbox = setupSandbox();
      execFileSync(
        'git',
        [
          '-c',
          'user.name=t',
          '-c',
          'user.email=t@example.com',
          'commit',
          '-q',
          '--allow-empty',
          '-m',
          'init',
        ],
        {cwd: sandbox.root}
      );
      const worktreeRoot = `${sandbox.root}-wt`;
      execFileSync(
        'git',
        ['worktree', 'add', '-q', '-b', 'wiki/2026-05-07-0536', worktreeRoot],
        {cwd: sandbox.root}
      );
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(
        [
          {
            argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
            result: okResult('wiki/2026-05-07-0536\n'),
          },
          {
            argv: ['rev-list', '--count', 'origin/main..HEAD'],
            result: okResult('0\n'),
          },
        ],
        recorded
      );

      try {
        const exit = run(['finish'], {cwd: worktreeRoot, runner});
        expect(exit).toBe(0);
        expect(stdio.outputs.join('')).toContain(
          'wiki/2026-05-07-0536 is held by a linked worktree, left for the caller to remove'
        );
        expect(recorded.find((c) => c.args[0] === 'checkout')).toBeUndefined();
        expect(recorded.find((c) => c.args[0] === 'branch')).toBeUndefined();
        expect(ghCalls(recorded)).toHaveLength(0);
      } finally {
        rmSync(worktreeRoot, {force: true, recursive: true});
      }
    });

    test('with no remote base ref: counts against the local base', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(
        [
          {
            argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
            result: okResult('wiki/2026-05-07-0537\n'),
          },
          {
            argv: [
              'rev-parse',
              '--verify',
              '--quiet',
              'refs/remotes/origin/main',
            ],
            result: failResult(1, ''),
          },
          {
            argv: ['rev-list', '--count', 'main..HEAD'],
            result: okResult('0\n'),
          },
        ],
        recorded
      );

      const exit = run(['finish'], {cwd: sandbox.root, runner});
      expect(exit).toBe(0);
      expect(stdio.outputs.join('')).toContain(
        'removed empty branch wiki/2026-05-07-0537'
      );
      expect(gitCalls(recorded)).toContainEqual({
        args: ['rev-list', '--count', 'main..HEAD'],
        command: 'git',
      });
    });

    test('push failure short-circuits before any gh call, exit 2', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const runner = buildRunner(
        [
          {
            argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
            result: okResult('wiki/2026-05-07-0534\n'),
          },
          {
            argv: ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
            result: okResult('origin/main\n'),
          },
          {
            argv: ['rev-list', '--count', 'origin/main..HEAD'],
            result: okResult('2\n'),
          },
          {
            argv: ['rev-parse', 'HEAD'],
            result: okResult('dddddddddddddddddddddddddddddddddddddddd\n'),
          },
          {
            argv: ['push', '-u', 'origin', 'wiki/2026-05-07-0534'],
            result: failResult(128, 'remote: rejected'),
          },
        ],
        recorded
      );

      const exit = run(['finish'], {cwd: sandbox.root, runner});
      expect(exit).toBe(2);
      expect(stdio.errors.join('')).toContain('remote: rejected');
      expect(ghCalls(recorded)).toHaveLength(0);
      expect(recorded.find((c) => c.args[0] === 'checkout')).toBeUndefined();
    });

    test('rejects unknown flag', () => {
      sandbox = setupSandbox();
      const exit = run(['finish', '--bogus'], {cwd: sandbox.root});
      expect(exit).toBe(1);
      expect(stdio.errors.join('')).toContain('unknown flag');
    });
  });

  describe('no subcommand writes the cost record', () => {
    // The /gaia-wiki playbook records the run once the merge wait returns, so
    // the recorded interval covers the wait; a record here would close it early.
    const currentBranch = (branch: string) => ({
      argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
      result: okResult(`${branch}\n`),
    });
    const aheadOfBase = (count: string) => [
      {
        argv: ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
        result: okResult('origin/main\n'),
      },
      {
        argv: ['rev-list', '--count', 'origin/main..HEAD'],
        result: okResult(`${count}\n`),
      },
    ];

    test.each(
      Array.of<{
        name: string;
        scenarios: {
          args: string[];
          exit: number;
          scripted: Parameters<typeof buildRunner>[0];
        }[];
      }>(
        {
          name: 'makes zero record calls, refused on main or in place',
          scenarios: [
            {
              args: ['begin'],
              exit: 0,
              scripted: [currentBranch('feature/x')],
            },
            {args: ['begin'], exit: 1, scripted: [currentBranch('main')]},
          ],
        },
        {
          name: 'makes zero record calls, committing or no-op',
          scenarios: [
            {
              args: ['commit'],
              exit: 0,
              scripted: [
                currentBranch('feature/x'),
                {
                  argv: ['status', '--porcelain=v1', '-z', '-uall'],
                  result: okResult(' M wiki/log.md\0'),
                },
              ],
            },
            {
              args: ['commit'],
              exit: 0,
              scripted: [
                currentBranch('feature/x'),
                {
                  argv: ['status', '--porcelain=v1', '-z', '-uall'],
                  result: okResult(''),
                },
              ],
            },
          ],
        },
        {
          name: 'a landed PR: no record call and no Cost line',
          scenarios: [
            {
              args: ['finish'],
              exit: 0,
              scripted: [
                currentBranch('wiki/2026-05-07-0532'),
                ...aheadOfBase('3'),
                {
                  argv: ['rev-parse', 'HEAD'],
                  result: okResult(
                    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n'
                  ),
                },
                {
                  argv: [
                    'pr',
                    'create',
                    '--draft',
                    '--title',
                    'wiki: 2026-05-07 05:32 UTC',
                    '--body',
                    'Automated /gaia-wiki landing (sync + consolidate + lint) via `gaia wiki chain finish`.',
                  ],
                  result: okResult(
                    'https://github.com/gaia-react/gaia/pull/712\n'
                  ),
                },
                {
                  argv: [
                    'pr',
                    'view',
                    'wiki/2026-05-07-0532',
                    '--json',
                    'state',
                    '--jq',
                    '.state',
                  ],
                  result: okResult('MERGED\n'),
                },
                {
                  argv: [
                    'pr',
                    'view',
                    'wiki/2026-05-07-0532',
                    '--json',
                    'files,headRefOid,baseRefName',
                  ],
                  result: okResult(
                    JSON.stringify({
                      baseRefName: 'main',
                      files: [{path: 'wiki/log.md'}],
                      headRefOid: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
                    })
                  ),
                },
              ],
            },
          ],
        },
        {
          name: 'an empty branch: no record call and no Cost line',
          scenarios: [
            {
              args: ['finish'],
              exit: 0,
              scripted: [
                currentBranch('wiki/2026-05-07-0533'),
                ...aheadOfBase('0'),
              ],
            },
          ],
        },
        {
          name: 'an in-place branch: no record call and no Cost line',
          scenarios: [
            {
              args: ['finish'],
              exit: 0,
              scripted: [currentBranch('feature/x')],
            },
          ],
        }
      ).map((row) => [row.name, row] as const)
    )('%s', (_name, {scenarios}) => {
      sandbox = setupSandbox();

      for (const {args, exit: expectedExit, scripted} of scenarios) {
        const recorded: RecordedCall[] = [];
        const runner = buildRunner(scripted, recorded);

        const exit = run(args, {cwd: sandbox.root, now: NOW, runner});
        expect(exit).toBe(expectedExit);
        expect(recordCalls(recorded)).toHaveLength(0);
      }

      expect(stdio.outputs.join('')).not.toContain('Cost:');
    });
  });

  describe('finish: out-of-scope stamp and statusline cache', () => {
    const BRANCH = 'wiki/2026-05-07-0532';
    const HEAD_SHA = 'b'.repeat(40);

    const prRecord = (
      paths: readonly string[],
      headRefOid: string = HEAD_SHA
    ): SpawnSyncReturns<string> =>
      okResult(
        JSON.stringify({
          baseRefName: 'main',
          files: paths.map((filePath) => ({path: filePath})),
          headRefOid,
        })
      );

    const finishRunner = (
      recorded: RecordedCall[],
      options: {
        draftState?: SpawnSyncReturns<string>;
        fetch?: SpawnSyncReturns<string>;
        head?: SpawnSyncReturns<string>;
        lookup?: SpawnSyncReturns<string>;
        post?: SpawnSyncReturns<string>;
        push?: SpawnSyncReturns<string>;
        ready?: SpawnSyncReturns<string>;
        record?: SpawnSyncReturns<string>;
        resolver?: SpawnSyncReturns<string>;
        visibility?: SpawnSyncReturns<string>;
      } = {}
    ): CommandRunner =>
      buildRunner(
        [
          {
            argv: [
              'repo',
              'view',
              '--json',
              'visibility',
              '--jq',
              '.visibility',
            ],
            result: options.visibility ?? okResult('PUBLIC\n'),
          },
          {
            argv: [
              'pr',
              'view',
              BRANCH,
              '--json',
              'isDraft',
              '--jq',
              '.isDraft',
            ],
            result: options.draftState ?? okResult('true\n'),
          },
          {
            argv: ['rev-parse', '--abbrev-ref', 'HEAD'],
            result: okResult(`${BRANCH}\n`),
          },
          {
            argv: ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
            result: okResult('origin/main\n'),
          },
          {
            argv: ['rev-list', '--count', 'origin/main..HEAD'],
            result: okResult('3\n'),
          },
          {
            argv: ['rev-parse', 'HEAD'],
            result: options.head ?? okResult(`${HEAD_SHA}\n`),
          },
          {
            argv: [
              'api',
              '--paginate',
              `repos/{owner}/{repo}/commits/${HEAD_SHA}/status`,
              '--jq',
              '.statuses[] | select(.context == "GAIA-Audit") | .state',
            ],
            result: options.lookup ?? okResult(''),
          },
          {
            argv: [
              'pr',
              'view',
              BRANCH,
              '--json',
              'files,headRefOid,baseRefName',
            ],
            result: options.record ?? prRecord(['wiki/log.md']),
          },
          {
            argv: ['fetch', 'origin', 'main'],
            result: options.fetch ?? okResult(''),
          },
          {
            argv: [
              '.gaia/scripts/resolve-audit-members.sh',
              '--root',
              // `resolveRepoRoot` returns the realpath, and the macOS tmpdir
              // is a symlink.
              realpathSync(sandbox.root),
              '--base',
              'origin/main',
            ],
            result: options.resolver ?? okResult(''),
          },
          {
            argv: [
              'api',
              '-X',
              'POST',
              `repos/{owner}/{repo}/statuses/${HEAD_SHA}`,
              '-f',
              'state=success',
              '-f',
              'context=GAIA-Audit',
              '-f',
              'description=skipped: out of scope',
            ],
            result: options.post ?? okResult(''),
          },
          {
            argv: ['pr', 'ready', BRANCH],
            result: options.ready ?? okResult(''),
          },
          {
            argv: ['push', '-u', 'origin', BRANCH],
            result: options.push ?? okResult(''),
          },
        ],
        recorded
      );

    test('a wiki-only diff posts the stamp after pr create and before pr merge', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];

      expect(finishLanding(sandbox.root, finishRunner(recorded))).toBe(0);

      const ordered = recorded.map((c) => [c.command, ...c.args].join(' '));
      const createIndex = ordered.findIndex((c) =>
        c.startsWith('gh pr create')
      );
      const stampIndex = ordered.findIndex((c) =>
        c.includes(`/statuses/${HEAD_SHA}`)
      );
      const mergeIndex = ordered.indexOf(
        `gh pr merge --squash --auto --delete-branch --match-head-commit ${HEAD_SHA}`
      );
      expect(statusCalls(recorded)).toHaveLength(1);
      expect(stampIndex).toBeGreaterThan(createIndex);
      expect(mergeIndex).toBeGreaterThan(stampIndex);
    });

    // Runs the real resolver, because the stub above cannot show that the path
    // classes let a wiki run's own report through.
    test('a report an instruction file names, with a page none names, posts the stamp and queues the merge', () => {
      sandbox = setupSandbox();
      const {root} = sandbox;

      const git = (...args: string[]): void => {
        execFileSync(
          'git',
          ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
          {cwd: root, stdio: 'ignore'}
        );
      };

      const write = (file: string, content: string): void => {
        mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
        writeFileSync(path.join(root, file), content, 'utf8');
      };
      write(
        '.gaia/audit/path-classes.json',
        JSON.stringify({
          instruction: ['.claude/**'],
          outOfScope: ['wiki/**', '.claude/**', '.gaia/**'],
          schema: 1,
        })
      );
      write('.claude/rules/x.md', 'Write `wiki/meta/lint-report.md`.\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'base');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      const changed = ['wiki/meta/lint-report.md', 'wiki/concepts/Unnamed.md'];
      changed.forEach((file) => {
        write(file, 'doc\n');
      });
      git('add', '-A');
      git('commit', '-q', '-m', 'wiki run');

      const resolver = '.gaia/scripts/resolve-audit-members.sh';
      const recorded: RecordedCall[] = [];
      const inner = finishRunner(recorded, {record: prRecord(changed)});
      const answers: SpawnSyncReturns<string>[] = [];

      const runner: CommandRunner = (command, args, spawnOptions) => {
        const result = inner(command, args, spawnOptions);

        if (args[0] !== resolver) return result;

        const answer = spawnSync(
          'bash',
          [
            path.join(resolveRepoRootFromImportMeta(import.meta.url), resolver),
            ...args.slice(1),
          ],
          {cwd: root, encoding: 'utf8'}
        );
        answers.push(answer);

        return answer;
      };

      expect(finishLanding(root, runner)).toBe(0);
      expect(answers.map(({status, stdout}) => ({status, stdout}))).toEqual([
        {status: 0, stdout: ''},
      ]);
      expect(statusCalls(recorded)).toHaveLength(1);
      expect(mergeCalls(recorded)).toHaveLength(1);
    });

    test('a head already carrying a GAIA-Audit success gets no stamp over it, and still lands', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const base = finishRunner(recorded);
      const currentStatus = `repos/{owner}/{repo}/commits/${HEAD_SHA}/status`;

      const runner: CommandRunner = (command, args, options) => {
        const result = base(command, args, options);

        return args.includes(currentStatus) ? okResult('success\n') : result;
      };

      expect(finishLanding(sandbox.root, runner)).toBe(0);
      expect(statusCalls(recorded)).toHaveLength(0);
      expect(recorded.map((c) => [c.command, ...c.args].join(' '))).toContain(
        `gh pr ready ${BRANCH}`
      );
      expect(mergeCalls(recorded)).toHaveLength(1);
    });

    test.for(
      Array.of<{
        expected: {isMarkedReady: boolean; merges: number; posts: number};
        isPastFirstPage?: boolean;
        lookup: SpawnSyncReturns<string>;
        name: string;
      }>(
        {
          expected: {isMarkedReady: true, merges: 1, posts: 1},
          lookup: okResult(''),
          name: 'a head carrying no GAIA-Audit status',
        },
        {
          expected: {isMarkedReady: true, merges: 1, posts: 0},
          lookup: okResult('success\n'),
          name: 'a head carrying success, which still lands',
        },
        {
          expected: {isMarkedReady: false, merges: 0, posts: 0},
          lookup: okResult('failure\n'),
          name: 'a head carrying failure',
        },
        {
          expected: {isMarkedReady: false, merges: 0, posts: 0},
          lookup: okResult('error\n'),
          name: 'a head carrying error',
        },
        {
          expected: {isMarkedReady: false, merges: 0, posts: 0},
          lookup: okResult('pending\n'),
          name: 'a head carrying pending',
        },
        {
          expected: {isMarkedReady: false, merges: 0, posts: 0},
          isPastFirstPage: true,
          lookup: okResult('failure\n'),
          name: 'a head carrying failure past the first page of statuses',
        },
        {
          expected: {isMarkedReady: false, merges: 0, posts: 0},
          lookup: failResult(1, 'HTTP 502'),
          name: 'a status lookup that fails',
        }
      )
    )(
      'no stamp, ready flip or auto-merge on a head with a non-success or unreadable GAIA-Audit status: $name',
      ({expected, isPastFirstPage, lookup}) => {
        sandbox = setupSandbox();
        const recorded: RecordedCall[] = [];
        const inner = finishRunner(recorded);
        const currentStatus = `repos/{owner}/{repo}/commits/${HEAD_SHA}/status`;

        const runner: CommandRunner = (command, args, spawnOptions) => {
          const result = inner(command, args, spawnOptions);

          if (!args.includes(currentStatus)) return result;

          // GitHub returns a later page only to a paginating request.
          return isPastFirstPage && !args.includes('--paginate') ?
              okResult('')
            : lookup;
        };

        finishLanding(sandbox.root, runner);

        expect({
          isMarkedReady: ghCalls(recorded).some(
            (entry) => entry.args[0] === 'pr' && entry.args[1] === 'ready'
          ),
          merges: mergeCalls(recorded).length,
          posts: statusCalls(recorded).length,
        }).toStrictEqual(expected);
      }
    );

    test('the pull request is created as a draft and marked ready only after the stamp posts, before auto-merge', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];

      expect(finishLanding(sandbox.root, finishRunner(recorded))).toBe(0);

      const ordered = recorded.map((c) => [c.command, ...c.args].join(' '));
      const createIndex = ordered.findIndex((c) =>
        c.startsWith('gh pr create')
      );
      const stampIndex = ordered.findIndex((c) =>
        c.includes(`/statuses/${HEAD_SHA}`)
      );
      const readyIndex = ordered.indexOf(`gh pr ready ${BRANCH}`);
      const mergeIndex = ordered.indexOf(
        `gh pr merge --squash --auto --delete-branch --match-head-commit ${HEAD_SHA}`
      );
      expect(ordered[createIndex]).toContain(' --draft ');
      expect(readyIndex).toBeGreaterThan(stampIndex);
      expect(mergeIndex).toBeGreaterThan(readyIndex);
    });

    test('a private repository opens the pull request ready and skips the ready flip', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];

      expect(
        finishLanding(
          sandbox.root,
          finishRunner(recorded, {
            draftState: okResult('false\n'),
            visibility: okResult('PRIVATE\n'),
          })
        )
      ).toBe(0);

      const createCall = ghCalls(recorded).find(
        (entry) => entry.args[0] === 'pr' && entry.args[1] === 'create'
      );
      expect(createCall?.args).not.toContain('--draft');
      expect(statusCalls(recorded)).toHaveLength(1);
      expect(
        ghCalls(recorded).some(
          (entry) => entry.args[0] === 'pr' && entry.args[1] === 'ready'
        )
      ).toBe(false);
      expect(mergeCalls(recorded)).toHaveLength(1);
    });

    test('a draft create refused for unsupported drafts is retried once without --draft', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const inner = finishRunner(recorded, {draftState: okResult('false\n')});

      const runner: CommandRunner = (command, args, spawnOptions) => {
        if (
          command === 'gh' &&
          args[1] === 'create' &&
          args.includes('--draft')
        ) {
          recorded.push({args: [...args], command});

          return failResult(1, 'Draft pull requests are not supported');
        }

        return inner(command, args, spawnOptions);
      };

      expect(finishLanding(sandbox.root, runner)).toBe(0);

      const creates = ghCalls(recorded).filter(
        (entry) => entry.args[0] === 'pr' && entry.args[1] === 'create'
      );
      expect(creates).toHaveLength(2);
      expect(creates[1]?.args).not.toContain('--draft');
      expect(mergeCalls(recorded)).toHaveLength(1);
    });

    test('a pull request whose stamp did not post is never marked ready', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];

      finishLanding(
        sandbox.root,
        finishRunner(recorded, {resolver: okResult('audited\n')})
      );
      expect(
        ghCalls(recorded).some(
          (entry) => entry.args[0] === 'pr' && entry.args[1] === 'ready'
        )
      ).toBe(false);
    });

    test('a failed ready flip keeps the posted status, skips auto-merge and names the manual command', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];

      const exit = finishLanding(
        sandbox.root,
        finishRunner(recorded, {ready: failResult(1, 'GraphQL: forbidden')})
      );
      expect(exit).toBe(1);
      expect(statusCalls(recorded)).toHaveLength(1);
      expect(mergeCalls(recorded)).toHaveLength(0);
      expect(stdio.errors.join('')).toContain('GraphQL: forbidden');
      expect(stdio.errors.join('')).toContain(`gh pr ready ${BRANCH}`);
    });

    test('an unreadable head commit queues no auto-merge, so none is unbound', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const inner = finishRunner(recorded);

      const runner: CommandRunner = (command, args, spawnOptions) => {
        if (command === 'git' && args.join(' ') === 'rev-parse HEAD') {
          recorded.push({args: [...args], command});

          return failResult(128, 'fatal: ambiguous argument HEAD');
        }

        return inner(command, args, spawnOptions);
      };

      expect(finishLanding(sandbox.root, runner)).not.toBe(0);
      expect(mergeCalls(recorded)).toHaveLength(0);
      expect(stdio.errors.join('')).toContain('auto-merge is not queued');
    });

    test.for(
      Array.of<{
        headRead: SpawnSyncReturns<string>;
        isQueued: boolean;
        // What every head read answers once the stamp is posted on the head the
        // stamp step verified.
        laterHead?: string;
        name: string;
      }>(
        {
          headRead: okResult(`${HEAD_SHA}\n`),
          isQueued: true,
          name: 'a readable head',
        },
        {
          headRead: failResult(128, 'fatal: ambiguous argument HEAD'),
          isQueued: false,
          name: 'a head read that fails',
        },
        {
          headRead: okResult(''),
          isQueued: false,
          name: 'a head read that prints nothing',
        },
        {
          headRead: okResult('  \n'),
          isQueued: false,
          name: 'a head read that prints only whitespace',
        },
        {
          headRead: okResult(`${HEAD_SHA}\n`),
          isQueued: true,
          laterHead: 'c'.repeat(40),
          name: 'a head that moves after the stamp step verified it',
        }
      )
    )(
      'auto-merge is queued only bound to the head the stamp step verified, never unbound or to a later one: $name',
      ({headRead, isQueued, laterHead}) => {
        sandbox = setupSandbox();
        const recorded: RecordedCall[] = [];
        const inner = finishRunner(recorded);

        const runner: CommandRunner = (command, args, spawnOptions) => {
          const hasMoved =
            laterHead !== undefined && statusCalls(recorded).length > 0;

          if (command === 'git' && args.join(' ') === 'rev-parse HEAD') {
            recorded.push({args: [...args], command});

            return hasMoved ? okResult(`${laterHead}\n`) : headRead;
          }

          const result = inner(command, args, spawnOptions);

          return (
              hasMoved &&
                command === 'gh' &&
                args.some((token) => token.includes('headRefOid'))
            ) ?
              prRecord(['wiki/log.md'], laterHead)
            : result;
        };

        const exit = finishLanding(sandbox.root, runner);
        const merges = mergeCalls(recorded);
        const pushed = gitCalls(recorded).some(
          (call) => call.args.join(' ') === `push -u origin ${BRANCH}`
        );

        expect(pushed).toBe(true);

        for (const merge of merges) {
          const flagIndex = merge.args.indexOf('--match-head-commit');

          expect(flagIndex).toBeGreaterThanOrEqual(0);
          expect(merge.args[flagIndex + 1]).toBe(HEAD_SHA);
        }

        expect(exit === 0).toBe(isQueued);
        // The stamp posts on exactly the lands that queue, so a moved head is
        // really reached after verification.
        expect(statusCalls(recorded)).toHaveLength(Number(isQueued));
        expect(merges).toHaveLength(Number(isQueued));
        expect(stdio.errors.join('').includes('auto-merge is not queued')).toBe(
          !isQueued
        );
      }
    );

    test.each(
      Array.of<{
        errors: string[];
        // 1 is a refusal a person acts on; 2 is a command that could not answer.
        exitCode: number;
        name: string;
        options: Parameters<typeof finishRunner>[1];
        statusCallCount: number;
      }>(
        {
          errors: ['outside wiki/'],
          exitCode: 1,
          name: 'a pull request path outside wiki/ posts nothing and queues no merge',
          options: {
            record: prRecord(['wiki/log.md', 'app/ahead-of-origin.ts']),
          },
          statusCallCount: 0,
        },
        {
          errors: ['not the commit this checkout'],
          exitCode: 1,
          name: 'a pull request head that is not the local HEAD posts nothing and queues no merge',
          options: {record: prRecord(['wiki/log.md'], 'e'.repeat(40))},
          statusCallCount: 0,
        },
        {
          errors: ['could not read the pull request'],
          exitCode: 2,
          name: 'a pull request record that cannot be read posts nothing and queues no merge',
          options: {record: failResult(1, 'HTTP 502')},
          statusCallCount: 0,
        },
        {
          errors: [
            'audited',
            'stays an open draft PR',
            `gh pr ready ${BRANCH}`,
          ],
          exitCode: 1,
          name: 'a labeled path class refuses the post, names the label, and queues no merge',
          options: {resolver: okResult('audited\n')},
          statusCallCount: 0,
        },
        {
          errors: ['audited', 'stays an open PR'],
          exitCode: 1,
          name: 'a pull request opened ready whose stamp is refused queues no merge',
          options: {
            draftState: okResult('false\n'),
            resolver: okResult('audited\n'),
            visibility: okResult('PRIVATE\n'),
          },
          statusCallCount: 0,
        },
        {
          errors: ['could not answer'],
          exitCode: 2,
          name: 'a resolver that cannot answer refuses the post and queues no merge',
          options: {resolver: failResult(2, 'no path classes')},
          statusCallCount: 0,
        },
        {
          errors: ['HTTP 403', 'PR Merge Workflow'],
          exitCode: 2,
          name: 'a failing status POST queues no merge and names the manual path',
          options: {post: failResult(1, 'HTTP 403')},
          statusCallCount: 1,
        },
        {
          errors: ['not JSON'],
          exitCode: 2,
          name: 'a pull request record that is not JSON queues no merge',
          options: {record: okResult('<html>')},
          statusCallCount: 0,
        },
        {
          errors: ['malformed'],
          exitCode: 2,
          name: 'a pull request record missing its fields queues no merge',
          options: {record: okResult('{}')},
          statusCallCount: 0,
        },
        {
          errors: ['outside wiki/'],
          exitCode: 1,
          name: 'a pull request listing no files queues no merge',
          options: {record: prRecord([])},
          statusCallCount: 0,
        },
        {
          errors: ['could not resolve the head commit'],
          exitCode: 2,
          name: 'a head commit that cannot be read queues no merge',
          options: {head: failResult(128, 'fatal: ambiguous argument HEAD')},
          statusCallCount: 0,
        },
        {
          errors: ['not a branch name'],
          exitCode: 1,
          name: 'a base name that reads as an option queues no merge',
          options: {
            record: okResult(
              JSON.stringify({
                baseRefName: '--upload-pack=x',
                files: [{path: 'wiki/log.md'}],
                headRefOid: HEAD_SHA,
              })
            ),
          },
          statusCallCount: 0,
        },
        {
          errors: ['could not fetch origin/main'],
          exitCode: 2,
          name: 'a base that cannot be fetched queues no merge',
          options: {fetch: failResult(128, 'fatal: unable to access')},
          statusCallCount: 0,
        },
        {
          errors: ['already carries GAIA-Audit failure'],
          exitCode: 1,
          name: 'a head already carrying a non-success GAIA-Audit queues no merge',
          options: {lookup: okResult('failure\n')},
          statusCallCount: 0,
        },
        {
          errors: ["could not read the head's statuses"],
          exitCode: 2,
          name: 'a status lookup that fails queues no merge',
          options: {lookup: failResult(1, 'HTTP 502')},
          statusCallCount: 0,
        },
        {
          errors: ['draft flip failed', 'stays an open draft PR'],
          exitCode: 1,
          name: 'a ready flip that fails after the stamp posts queues no merge',
          options: {ready: failResult(1, 'GraphQL: forbidden')},
          statusCallCount: 1,
        }
      ).map((row) => [row.name, row] as const)
    )(
      'a refused or failed stamp queues no auto-merge: %s',
      (_name, {errors, exitCode, options, statusCallCount}) => {
        sandbox = setupSandbox();
        const recorded: RecordedCall[] = [];

        const exit = finishLanding(
          sandbox.root,
          finishRunner(recorded, options)
        );
        expect(exit).toBe(exitCode);
        expect(statusCalls(recorded)).toHaveLength(statusCallCount);
        expect(mergeCalls(recorded)).toHaveLength(0);
        expect(stdio.errors.join('')).toContain('auto-merge is not queued');

        for (const error of errors) {
          expect(stdio.errors.join('')).toContain(error);
        }
      }
    );

    test('reads the pull request, never a local diff, and resolves members against the fetched remote base', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];

      expect(finishLanding(sandbox.root, finishRunner(recorded))).toBe(0);
      expect(
        recorded.some((c) => c.command === 'git' && c.args[0] === 'diff')
      ).toBe(false);
      const resolverCall = recorded.find((c) =>
        c.args.includes('.gaia/scripts/resolve-audit-members.sh')
      );
      expect(resolverCall?.args.at(-1)).toBe('origin/main');
    });

    // The main checkout's state file has not advanced until the merge lands
    // and cleanup pulls it, so the cache is refreshed then, not here.
    test.each(
      Array.of<{
        exit: number;
        name: string;
        options: Parameters<typeof finishRunner>[1];
      }>(
        {
          exit: 0,
          name: 'a queued land leaves the cache untouched',
          options: {},
        },
        {
          exit: 2,
          name: 'a push failure leaves the cache untouched',
          options: {push: failResult(128, 'remote: rejected')},
        }
      ).map((row) => [row.name, row] as const)
    )('%s', (_name, {exit, options}) => {
      sandbox = setupSandbox();
      mkdirSync(path.dirname(cachePathOf(sandbox.root)), {recursive: true});
      const seeded = JSON.stringify({
        checkedAt: 1_700_000_000,
        wikiDriftCount: 27,
      });
      writeFileSync(cachePathOf(sandbox.root), seeded, 'utf8');

      expect(finishLanding(sandbox.root, finishRunner([], options))).toBe(exit);
      expect(readFileSync(cachePathOf(sandbox.root), 'utf8')).toBe(seeded);
    });
  });

  describe('dispatch', () => {
    test('--help prints usage without invoking git', () => {
      sandbox = setupSandbox();
      const recorded: RecordedCall[] = [];
      const runner = buildRunner([], recorded);

      const exit = run(['--help'], {cwd: sandbox.root, runner});
      expect(exit).toBe(0);
      expect(stdio.outputs.join('')).toContain('Usage:');
      expect(recorded).toHaveLength(0);
    });

    test('refresh-nudge with no statusline cache: exit 0, says so, creates nothing', () => {
      sandbox = setupSandbox();

      const exit = run(['refresh-nudge'], {cwd: sandbox.root});
      expect(exit).toBe(0);
      expect(stdio.outputs.join('')).toContain(
        'chain refresh-nudge: no statusline cache to refresh'
      );
      expect(existsSync(cachePathOf(sandbox.root))).toBe(false);
    });

    test.each(
      [
        {
          args: ['refresh-nudge', '--force'],
          error: 'takes no arguments',
          name: 'refresh-nudge rejects arguments: exit 1',
        },
        {
          args: ['bogus'],
          error: 'unknown wiki chain action',
          name: 'unknown action: exit 1',
        },
      ].map((row) => [row.name, row] as const)
    )('%s', (_name, {args, error}) => {
      sandbox = setupSandbox();

      expect(run(args, {cwd: sandbox.root})).toBe(1);
      expect(stdio.errors.join('')).toContain(error);
    });
  });
});
