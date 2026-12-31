/**
 * How the landing's out-of-scope stamp reports a path-classes refusal, which of
 * the land's calls are bounded, and which CI verdicts stop the land. `chain.test.ts` holds the stamp's
 * refuse-or-post cases.
 */
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import type {SpawnSyncReturns} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {defaultRunner} from './branch.js';
import type {CommandRunner} from './branch.js';
import {PATH_CLASSES_REFUSALS} from './land.js';
import {checkPullRequestCi} from './pr-ci-check.js';
import {queueAutoMerge} from './pr-landing.js';

const [PATH_CLASSES_KEY_REFUSAL] = PATH_CLASSES_REFUSALS;

const BRANCH = 'wiki/2026-05-07-0532';
const HEAD_SHA = 'a'.repeat(40);

const okResult = (stdout = ''): SpawnSyncReturns<string> => ({
  output: ['', stdout, ''] as never,
  pid: 0,
  signal: null,
  status: 0,
  stderr: '',
  stdout,
});

type Override = (line: string) => SpawnSyncReturns<string> | undefined;

type RecordedCall = {isBounded: boolean; line: string};

/** A land that queues auto-merge, unless `override` answers a call. */
const landingRunner =
  (recorded: RecordedCall[], override?: Override): CommandRunner =>
  (command, args, options) => {
    const line = [command, ...args].join(' ');
    recorded.push({isBounded: (options.timeout ?? 0) > 0, line});
    const overridden = override?.(line);

    if (overridden !== undefined) return overridden;

    if (line === 'git rev-parse HEAD') return okResult(`${HEAD_SHA}\n`);

    if (line.startsWith('gh pr create')) {
      return okResult('https://github.com/gaia/example/pull/42\n');
    }

    if (line.includes('headRefOid')) {
      return okResult(
        JSON.stringify({
          baseRefName: 'main',
          files: [{path: 'wiki/log.md'}],
          headRefOid: HEAD_SHA,
        })
      );
    }

    return okResult();
  };

const land = (runner: CommandRunner): ReturnType<typeof queueAutoMerge> =>
  queueAutoMerge({
    branch: BRANCH,
    prBody: 'body',
    prTitle: 'title',
    repoRoot: '/repo',
    runner,
  });

/** The wait script's shape when its `gh` call never answers. */
const stalledRunner: CommandRunner = (_command, _args, options) =>
  defaultRunner('bash', ['-c', "trap 'exit 143' TERM; sleep 3; :"], {
    ...options,
    cwd: process.cwd(),
    timeout: 200,
  });

const runWithCiAnswer = (
  answer: Partial<SpawnSyncReturns<string>>
): {failureCode?: number; merges: number; posts: number} => {
  const recorded: RecordedCall[] = [];
  const {failureCode} = land(
    landingRunner(recorded, (line) =>
      line.includes('pr-wait-merge.sh') ? {...okResult(), ...answer} : undefined
    )
  );
  const count = (part: string): number =>
    recorded.filter(({line}) => line.includes(part)).length;

  return {
    failureCode,
    merges: count('gh pr merge'),
    posts: count('/statuses/'),
  };
};

describe('landing out-of-scope stamp', () => {
  let errors: string[] = [];

  beforeEach(() => {
    errors = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      errors.push(String(chunk));

      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('a path classes key that is not a class refuses with exit 1, prints the resolver refusal and names the rerun, not the PR Merge Workflow', () => {
    const recorded: RecordedCall[] = [];

    const landed = land(
      landingRunner(recorded, (line) =>
        line.includes('resolve-audit-members.sh') ?
          {
            ...okResult(),
            status: 2,
            stderr: `resolve-audit-members: the path classes in x.json ${PATH_CLASSES_KEY_REFUSAL} (specalist)`,
          }
        : undefined
      )
    );

    expect(landed.failureCode).toBe(1);
    expect(
      recorded.filter(({line}) => line.includes('/statuses/'))
    ).toHaveLength(0);
    expect(
      recorded.filter(({line}) => line.startsWith('gh pr merge'))
    ).toHaveLength(0);
    expect(errors.join('')).toContain(
      `the path classes in x.json ${PATH_CLASSES_KEY_REFUSAL} (specalist)`
    );
    expect(errors.join('')).toContain('then run gaia wiki chain finish again');
    expect(errors.join('')).not.toContain('PR Merge Workflow');
    // The rerun marks the draft ready itself, so no manual-merge step is named.
    expect(errors.join('')).toContain('stays an open draft PR');
    expect(errors.join('')).not.toContain('gh pr ready');
  });

  test('a wildcard glob refuses too, rather than reading as a failed command', () => {
    const landed = land(
      landingRunner([], (line) =>
        line.includes('resolve-audit-members.sh') ?
          {
            ...okResult(),
            status: 2,
            stderr: `audit-scope: the path classes in x.json ${PATH_CLASSES_REFUSALS[1]} (docs/?.md)`,
          }
        : undefined
      )
    );

    expect(landed.failureCode).toBe(1);
    expect(errors.join('')).toContain('then run gaia wiki chain finish again');
    expect(errors.join('')).not.toContain('could not answer');
  });

  // Each refusal is matched by its words, so they must be the classifier's.
  test('the matched refusals are the ones the path classifier prints', () => {
    const classifier = readFileSync(
      new URL(
        '../../../../../.claude/hooks/lib/audit-scope.sh',
        import.meta.url
      ),
      'utf8'
    );

    for (const refusal of PATH_CLASSES_REFUSALS) {
      expect(classifier).toContain(refusal);
    }
  });

  test('every network call of a land is bounded', () => {
    const recorded: RecordedCall[] = [];

    expect(land(landingRunner(recorded)).failureCode).toBeUndefined();
    expect(
      recorded.filter(({isBounded}) => isBounded).map(({line}) => line)
    ).toStrictEqual(
      expect.arrayContaining(
        [
          'git push',
          '--json number,url,state',
          'gh repo view',
          'gh pr create',
          'pr-review-gate.sh check',
          'pr-wait-merge.sh --pr 42 --where-unenforced --attempts 1',
          'files,headRefOid,baseRefName',
          'git fetch',
          'resolve-audit-members.sh',
          '--paginate',
          '-X POST',
          'isDraft',
          'gh pr ready',
          'gh pr merge',
        ].map((part) => expect.stringContaining(part) as string)
      )
    );
  });

  test.each([
    [
      'pending or unread CI',
      5,
      'TIMEOUT',
      'many lines\nGREEN was not proved: Vitest.',
      1,
    ],
    ['a failed CI job', 4, 'CHECK_FAILED', 'a CI job of PR #42 failed', 1],
    ['a check that could not run', 127, '', 'No such file', 2],
  ])(
    '%s stops the land before the stamp and the merge, and names the wait and the rerun',
    (_name, status, verdict, stderr, failureCode) => {
      expect(
        runWithCiAnswer({status, stderr, stdout: `${verdict}\n`})
      ).toStrictEqual({failureCode, merges: 0, posts: 0});

      const printed = errors.join('');
      expect(printed).toContain(stderr.split('\n').at(-1));
      expect(printed).toContain(
        'bash .gaia/scripts/pr-wait-merge.sh --pr 42 --where-unenforced --attempts 20'
      );
      expect(printed).toContain('then run gaia wiki chain finish again');
    }
  );

  test.each([
    [3, 'CONFLICTING', true, true],
    [4, 'CHECK_FAILED', true, true],
    [5, 'TIMEOUT', false, true],
    [6, 'CLOSED', true, false],
  ])(
    'exit %i (%s) says whether to fix first and whether the pull request is open',
    (status, verdict, isFixFirst, isOpen) => {
      runWithCiAnswer({status, stderr: 'why', stdout: `${verdict}\n`});

      const printed = errors.join('');
      expect(printed.includes('Fix what it names')).toBe(isFixFirst);
      expect(printed.includes('stays open')).toBe(isOpen);
    }
  );

  test('a stalled CI check that traps TERM still ends at its time bound', () => {
    const startedAt = Date.now();

    const checked = checkPullRequestCi({
      cwd: '/repo',
      prNumber: 42,
      runner: stalledRunner,
    });

    expect(Date.now() - startedAt).toBeLessThan(2000);
    expect(checked).toMatchObject({isUnavailable: true});
  });

  test('a project with none of the CI jobs lands as before', () => {
    expect(runWithCiAnswer({status: 8, stdout: 'NO_CHECKS\n'})).toStrictEqual({
      failureCode: undefined,
      merges: 1,
      posts: 1,
    });
  });

  test('a status lookup that stalls past its bound exits 2 and queues no merge', () => {
    const recorded: RecordedCall[] = [];

    const landed = land(
      landingRunner(recorded, (line) =>
        line.includes('--paginate') ?
          {
            ...okResult(),
            error: new Error('spawnSync gh ETIMEDOUT'),
            status: null,
          }
        : undefined
      )
    );

    expect(landed.failureCode).toBe(2);
    expect(
      recorded.filter(({line}) => line.startsWith('gh pr merge'))
    ).toHaveLength(0);
  });
});
