import {describe, expect, test, vi} from 'vitest';
import {collectCi, readStartChecks, waitForCi} from '../ci.js';
import {
  BASE_TIP,
  instantSleeps,
  MERGE_BASE,
  MOVED_HEAD,
  NEW_HEAD,
  OLD_HEAD,
  setup,
} from './ci-fixture.js';
import {fail} from './fake-effects.js';

vi.mock('../review.js', () => ({
  addFindings: (_context: unknown, source: string, raw: object[]) =>
    raw.map((entry, index) => ({...entry, id: `${source}#${index + 1}`})),
}));

const checkRun = (conclusion: string, id = '99'): object => ({
  name: 'test',
  state: conclusion,
  url: `https://github.com/o/r/actions/runs/${id}/job/1`,
});

// The second required check, `build`; a null conclusion is still running.
const build = (conclusion: null | string): object => ({
  ...checkRun(conclusion ?? '', '98'),
  name: 'build',
  state: conclusion,
});

const stageNames = (
  files: ReadonlyMap<string, string>,
  auditFolder: string
): string[] =>
  (files.get(`${auditFolder}/events.jsonl`) ?? '')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as {kind: string; name?: string})
    .filter(({kind}) => kind === 'stage-time')
    .map(({name}) => name ?? '');

const logOf = (name: string, count: number): string[] =>
  Array.from({length: count}, (_, index) => `${name}\tRun\tline ${index}`);

// A job's line of `gh run view --json jobs`, its start and end as `mm:ss`.
const times = (job: string, start: string, end: string): string =>
  `${job}\t2026-01-01T00:${start}Z\t2026-01-01T00:${end}Z`;

describe('waitForCi', () => {
  test('returns green on a green wait', async () => {
    const {context} = setup({wait: {exitCode: 0}});

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
  });

  test('bounds the wait to 45 minutes', async () => {
    const {context, effects} = setup({wait: {exitCode: 0}});

    await waitForCi(context);

    const args = effects.runs[0]?.args ?? [];
    const attempts = Number(args[args.indexOf('--attempts') + 1]);
    const interval = Number(args[args.indexOf('--interval') + 1]);

    expect(args).toContain('--until-green');
    expect((attempts - 1) * interval).toBe(45 * 60);
    // A gh call hung inside the script is stopped, past the script's own bound.
    expect(effects.runs[0]?.options?.timeoutSeconds).toBeGreaterThan(45 * 60);
  });

  test('blames a check that fails here and passes on the base branch', async () => {
    const {context, effects} = setup({
      heads: {
        [BASE_TIP]: {runs: [checkRun('success', '1')]},
        [NEW_HEAD]: {runs: [checkRun('failure')]},
      },
      wait: {exitCode: 4},
    });
    const result = await waitForCi(context);

    expect(result.kind).toBe('new-failures');
    // A stalled log download is stopped like every other gh call.
    expect(
      effects.runs.find((run) => run.args.includes('--log-failed'))?.options
        ?.timeoutSeconds
    ).toBeGreaterThan(0);

    const findings = result.kind === 'new-failures' ? result.findings : [];

    expect(findings).toMatchObject([
      {category: 'ci', file: 'test', severity: 'Critical'},
    ]);
    expect(
      (findings[0] as unknown as {failure_scenario: string}).failure_scenario
    ).toMatch(/boom$/);
  });

  // The check under test is the job named `test`, which gathers the others.
  test.each([
    {jobs: [{count: 80, kept: 60, name: 'leg'}], title: 'one failed leg'},
    {
      jobs: [
        {count: 80, kept: 60, name: 'leg'},
        {count: 90, kept: 60, name: 'other leg'},
        {count: 5, kept: 5, name: 'short'},
      ],
      title: 'several failed jobs, the last not hiding the first',
    },
    {
      jobs: Array.from({length: 20}, (_, index) => ({
        count: 80,
        kept: 15,
        name: `shard ${index}`,
      })),
      title: 'a wide matrix, sharing the bound',
    },
  ])(
    'keeps the end of each failed job when the job that gathers them prints last: $title',
    async ({jobs}) => {
      const gatherer = logOf('test', 50);
      const {context} = setup({
        heads: {
          [BASE_TIP]: {runs: [checkRun('success', '1')]},
          [NEW_HEAD]: {runs: [checkRun('failure')]},
        },
        log: [
          ...jobs.flatMap(({count, name}) => logOf(name, count)),
          ...gatherer,
        ].join('\n'),
        wait: {exitCode: 4},
      });
      const result = await waitForCi(context);
      const [finding] = (result.kind === 'new-failures' ?
        result.findings
      : []) as unknown as {
        failure_scenario: string;
      }[];

      expect(finding?.failure_scenario.split('\n')).toEqual([
        ...jobs.flatMap(({count, kept, name}) =>
          logOf(name, count).slice(-kept)
        ),
        ...gatherer,
      ]);
    }
  );

  // `value sets` runs beside the legs and `test` waits on them.
  test.each([
    ['value sets', ['value sets']],
    ['test', ['leg', 'test']],
  ])(
    'the finding for %s holds only the jobs it gathers, never another required check',
    async (name, kept) => {
      const row = {...checkRun('failure'), name};
      const {context} = setup({
        heads: {
          [NEW_HEAD]: {
            runs: ['value sets', 'test', 'other required'].map((check) =>
              check === name ? row : {...checkRun('success'), name: check}
            ),
          },
        },
        jobs: [
          times('value sets', '00:00', '01:00'),
          times('leg', '00:00', '05:00'),
          times('other required', '00:00', '00:30'),
          times('test', '05:05', '05:30'),
        ].join('\n'),
        log: ['value sets', 'leg', 'other required', 'test']
          .flatMap((job) => logOf(job, 1))
          .join('\n'),
        required: ['value sets', 'test', 'other required'],
        wait: {exitCode: 4},
      });
      const result = await waitForCi(context);
      const [finding] = (result.kind === 'new-failures' ?
        result.findings
      : []) as unknown as {failure_scenario: string}[];

      expect(finding?.failure_scenario.split('\n')).toEqual(
        kept.flatMap((job) => logOf(job, 1))
      );
    }
  );

  test.each([
    ['a failed check', 4],
    ['a check to run again', 5],
  ])(
    'looks for %s on the commit the run left, not where HEAD moved to',
    async (_, exitCode) => {
      const {context, effects} = setup({
        headNow: MOVED_HEAD,
        heads: {
          [BASE_TIP]: {runs: [checkRun('success', '1')]},
          [MOVED_HEAD]: {runs: [checkRun('failure')]},
        },
        wait: {exitCode},
      });

      instantSleeps(effects);
      await waitForCi(context).catch(() => {});

      const read = effects.runs
        .map(({args}) => /commits\/([0-9a-f]+)\//.exec(args[2] ?? '')?.[1])
        .filter((sha) => sha !== undefined);

      expect(read).toContain(NEW_HEAD);
      expect(read).not.toContain(MOVED_HEAD);
    }
  );

  describe('a check only cancelled on the commit the run left', () => {
    const passedBefore = {
      runs: [
        checkRun('success', '1'),
        {...checkRun('success', '1'), name: 'build'},
      ],
    };

    test.each([
      ['cancelled', checkRun('cancelled')],
      [
        'failed for its cancelled legs alone',
        {...checkRun('failure'), app: 'github-actions', id: 10},
      ],
    ])(
      'is not blamed once HEAD moved, and parks the run (%s)',
      async (_, run) => {
        const {context} = setup({
          annotations: {10: 'Cancelled legs'},
          headNow: MOVED_HEAD,
          heads: {[BASE_TIP]: passedBefore, [NEW_HEAD]: {runs: [run]}},
          wait: {exitCode: 4},
        });

        await expect(waitForCi(context)).rejects.toMatchObject({
          stopping: [],
          verdict: 'parked',
        });
      }
    );

    test('leaves a check that really failed there blamed once HEAD moved', async () => {
      const {context} = setup({
        headNow: MOVED_HEAD,
        heads: {
          [BASE_TIP]: passedBefore,
          [NEW_HEAD]: {runs: [checkRun('cancelled'), build('failure')]},
        },
        required: ['test', 'build'],
        wait: {exitCode: 4},
      });

      await expect(waitForCi(context)).resolves.toMatchObject({
        findings: [{file: 'build'}],
        kind: 'new-failures',
      });
    });

    test('is blamed while HEAD has not moved', async () => {
      const {context} = setup({
        heads: {
          [BASE_TIP]: passedBefore,
          [NEW_HEAD]: {runs: [checkRun('cancelled')]},
        },
        wait: {exitCode: 4},
      });

      await expect(waitForCi(context)).resolves.toMatchObject({
        findings: [{file: 'test'}],
        kind: 'new-failures',
      });
    });
  });

  test('is green when only the GAIA-Audit status an earlier run left failed the wait', async () => {
    const {context} = setup({
      heads: {
        [NEW_HEAD]: {
          runs: [checkRun('success')],
          statuses: [{name: 'GAIA-Audit', state: 'failure', url: ''}],
        },
      },
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
  });

  test.each([
    [
      'it conflicts once GitHub has judged it',
      ['UNKNOWN', 'CONFLICTING'],
      'the base branch conflicts with the pull request',
    ],
    [
      'GitHub never judges it',
      ['UNKNOWN'],
      'GitHub did not say whether the pull request conflicts',
    ],
  ])(
    'parks, not green, on an old failed GAIA-Audit status when %s',
    async (_, mergeable, message) => {
      const {context, effects} = setup({
        heads: {[NEW_HEAD]: {runs: [checkRun('success')]}},
        mergeable,
        wait: {exitCode: 4},
      });

      instantSleeps(effects);

      await expect(waitForCi(context)).rejects.toMatchObject({
        message: expect.stringContaining(message) as string,
        verdict: 'parked',
      });
    }
  );

  test('judges by the merge base when the base branch tip skipped the check', async () => {
    const {context} = setup({
      heads: {
        [BASE_TIP]: {runs: [checkRun('skipped', '2')]},
        [MERGE_BASE]: {runs: [checkRun('failure', '1')]},
        [NEW_HEAD]: {runs: [checkRun('failure')]},
      },
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).rejects.toThrow(
      'it also fails on the base branch'
    );
  });

  test('parks on a check that also fails on the base branch, without blaming or rerunning it', async () => {
    const {context, effects} = setup({
      heads: {
        [BASE_TIP]: {runs: [checkRun('failure', '1')]},
        [NEW_HEAD]: {runs: [checkRun('failure')]},
      },
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).rejects.toMatchObject({
      message: expect.stringMatching(
        /the pull request did not cause.*test: it also fails on the base branch/
      ) as string,
      verdict: 'parked',
    });
    expect(context.state.ciNotOurs).toEqual([
      'test: it also fails on the base branch',
    ]);
    expect(effects.runs.some(({args}) => args.includes('rerun'))).toBe(false);
  });

  // GitHub lists a lost runner as a failed job with no failed step.
  test.each([
    ['the job itself', ['test\t\t\tfailure\t0']],
    [
      'a job it gathers',
      [
        'leg\t2026-01-01T00:00:00Z\t2026-01-01T00:01:00Z\tfailure\t0',
        'test\t2026-01-01T00:02:00Z\t2026-01-01T00:03:00Z\tfailure\t1',
      ],
    ],
  ])('does not blame a check the CI service broke: %s', async (_, jobs) => {
    const {context} = setup({
      heads: {[NEW_HEAD]: {runs: [checkRun('failure')]}},
      jobs: jobs.join('\n'),
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).rejects.toMatchObject({
      message: expect.stringContaining(
        'test: the CI service broke before a step failed'
      ) as string,
      verdict: 'parked',
    });
  });

  test('blames a check when one of the failed jobs it gathers failed in a step', async () => {
    const {context} = setup({
      heads: {[NEW_HEAD]: {runs: [checkRun('failure')]}},
      jobs: [
        `${times('leg', '00:00', '01:00')}\tfailure\t0`,
        `${times('other', '00:00', '01:00')}\tfailure\t1`,
        `${times('test', '02:00', '03:00')}\tfailure\t1`,
      ].join('\n'),
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).resolves.toMatchObject({
      findings: [{file: 'test'}],
    });
  });

  describe('a check that fails with another still running', () => {
    const redOnBase = {
      [BASE_TIP]: {
        runs: [
          checkRun('failure', '1'),
          {...checkRun('success', '1'), name: 'build'},
        ],
      },
    };

    test('waits for the running one and takes every failure at once', async () => {
      const {context, effects} = setup({
        heads: {
          ...redOnBase,
          [NEW_HEAD]: {runs: [checkRun('failure'), build(null)]},
        },
        laterRuns: {
          [NEW_HEAD]: [
            [checkRun('failure'), build(null)],
            [checkRun('failure'), build('failure')],
          ],
        },
        required: ['test', 'build'],
        wait: {exitCode: 4},
      });
      const slept = instantSleeps(effects);
      const result = await waitForCi(context);

      expect(slept).toEqual([30_000, 30_000]);
      expect(
        result.kind === 'new-failures' ? result.findings : []
      ).toMatchObject([{file: 'build'}]);
      expect(context.state.ciNotOurs).toEqual([
        'test: it also fails on the base branch',
      ]);
    });

    test('parks when the running check never finishes within the bound', async () => {
      const {context, effects} = setup({
        heads: {
          ...redOnBase,
          [NEW_HEAD]: {runs: [checkRun('failure'), build(null)]},
        },
        required: ['test', 'build'],
        wait: {exitCode: 4},
      });

      instantSleeps(effects);

      await expect(waitForCi(context)).rejects.toMatchObject({
        isUnfinishedOnly: true,
        message: 'CI did not finish',
        verdict: 'parked',
      });
    });
  });

  test("judges by the merge base while the base branch's own check still runs", async () => {
    const {context} = setup({
      heads: {
        [BASE_TIP]: {runs: [{...checkRun('', '2'), state: null}]},
        [MERGE_BASE]: {runs: [checkRun('failure', '1')]},
        [NEW_HEAD]: {runs: [checkRun('failure')]},
      },
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).rejects.toThrow(
      'it also fails on the base branch'
    );
  });

  test('blames a check that was only cancelled on the base branch', async () => {
    const {context} = setup({
      heads: {
        [BASE_TIP]: {runs: [checkRun('cancelled', '1')]},
        [NEW_HEAD]: {runs: [checkRun('failure')]},
      },
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).resolves.toMatchObject({
      kind: 'new-failures',
    });
    expect(context.state.ciNotOurs).toEqual([]);
  });

  test('blames a check whose failure on the base branch only reports cancelled legs', async () => {
    const {context} = setup({
      annotations: {10: 'Cancelled legs'},
      heads: {
        [BASE_TIP]: {
          runs: [{...checkRun('failure', '1'), app: 'github-actions', id: 10}],
        },
        [NEW_HEAD]: {runs: [checkRun('failure')]},
      },
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).resolves.toMatchObject({
      kind: 'new-failures',
    });
  });

  test('blames a check that failed then passed on a rerun on the base branch', async () => {
    const {context} = setup({
      heads: {
        [BASE_TIP]: {
          runs: [
            {...checkRun('success', '2'), id: 20},
            {...checkRun('failure', '1'), id: 10},
          ],
        },
        [NEW_HEAD]: {runs: [checkRun('failure')]},
      },
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).resolves.toMatchObject({
      kind: 'new-failures',
    });
  });

  test('reads a failing commit status too', async () => {
    const {context} = setup({
      heads: {
        [BASE_TIP]: {statuses: [{name: 'test', state: 'success', url: ''}]},
        [NEW_HEAD]: {statuses: [{name: 'test', state: 'failure', url: ''}]},
      },
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).resolves.toMatchObject({
      kind: 'new-failures',
    });
  });

  test.each([
    [5, 'CI did not finish', true],
    [124, 'CI did not finish', true],
    [3, 'the base branch conflicts with the pull request', false],
    [6, 'closed', false],
    [2, 'refused', true],
  ])('parks on wait exit %i', async (exitCode, text, isUnfinishedOnly) => {
    const {context} = setup({wait: {exitCode, stderr: 'refused'}});

    await expect(waitForCi(context)).rejects.toMatchObject({
      isUnfinishedOnly,
      message: expect.stringContaining(text) as string,
      verdict: 'parked',
    });
  });

  test.each([
    ['ends at its bound', 5],
    ['passes its deadline', 124],
  ])(
    'parks naming /setup-gaia, and reruns nothing, when the base branch requires no check and the wait %s',
    async (_, exitCode) => {
      const {context, effects} = setup({declared: [], wait: {exitCode}});

      await expect(waitForCi(context)).rejects.toMatchObject({
        isUnfinishedOnly: true,
        message: expect.stringMatching(
          /^the base branch requires no check.*\/setup-gaia to register GAIA-Audit/
        ) as string,
        verdict: 'parked',
      });
      expect(effects.runs.some(({args}) => args.includes('cancel'))).toBe(
        false
      );
      expect(
        effects.runs.filter(({args}) => args.includes('--until-green'))
      ).toHaveLength(1);
    }
  );

  test.each([
    ['only GAIA-Audit is declared', ['GAIA-Audit'], 5],
    ['a declared check is pending', ['test'], 5],
    ["the wait's deadline passed", ['test'], 124],
  ])('parks on an unfinished CI when %s', async (_, declared, exitCode) => {
    const {context} = setup({declared, wait: {exitCode}});

    await expect(waitForCi(context)).rejects.toThrow('CI did not finish');
  });

  test('parks on an unfinished CI when the declared checks cannot be read', async () => {
    const {context, effects} = setup({declared: [], wait: {exitCode: 5}});
    const {run} = effects;

    effects.run = (command, args, options) =>
      command === 'gh' ? fail('gh down') : run(command, args, options);

    await expect(waitForCi(context)).rejects.toThrow('CI did not finish');
  });

  test('parks when the failed checks cannot be read', async () => {
    const {context, effects} = setup({wait: {exitCode: 4}});

    effects.run = (command) =>
      command === 'bash' ?
        {exitCode: 4, stderr: '', stdout: ''}
      : fail('gh down');

    await expect(waitForCi(context)).rejects.toMatchObject({
      isUnfinishedOnly: false,
      verdict: 'parked',
    });
  });
});

const timed = (name: string, startedAt: string, completedAt: string) => ({
  completed_at: `2026-12-06T${completedAt}:00Z`,
  id: 1,
  name,
  started_at: `2026-12-06T${startedAt}:00Z`,
  state: 'success',
  url: '',
});

describe('readStartChecks', () => {
  test('says when CI ran, without the hours before a rerun or an advisory check that outlasts the required ones', () => {
    const {context} = setup({
      heads: {
        [OLD_HEAD]: {
          runs: [
            timed('test', '14:00', '14:05'),
            timed('build', '10:00', '10:02'),
            timed('shard', '10:01', '10:10'),
            timed('advisory', '14:04', '16:00'),
          ],
        },
      },
      required: ['build', 'test'],
      wait: {exitCode: 0},
    });

    expect(readStartChecks(context, OLD_HEAD)).toEqual({
      ciBefore: [
        {
          completedAt: '2026-12-06T10:10:00.000Z',
          startedAt: '2026-12-06T10:00:00.000Z',
        },
        {
          completedAt: '2026-12-06T14:05:00.000Z',
          startedAt: '2026-12-06T14:00:00.000Z',
        },
      ],
    });
  });

  test('does not say when CI ran when one required check names no times', () => {
    const {context} = setup({
      heads: {
        [OLD_HEAD]: {
          runs: [timed('test', '14:00', '14:05')],
          statuses: [{id: 2, name: 'build', state: 'success', url: ''}],
        },
      },
      required: ['build', 'test'],
      wait: {exitCode: 0},
    });

    expect(readStartChecks(context, OLD_HEAD).ciBefore).toBeUndefined();
  });

  test('judges a commit status by its newest post, and does not wait for a check with no run when no Actions job runs', () => {
    const {context, effects} = setup({
      heads: {
        [OLD_HEAD]: {
          statuses: [
            {id: 2, name: 'test', state: 'success', url: ''},
            {id: 1, name: 'test', state: 'failure', url: ''},
          ],
        },
      },
      required: ['test', 'path-filtered'],
      wait: {exitCode: 0},
    });

    expect(readStartChecks(context, OLD_HEAD).problem).toBeUndefined();
    // No gh read of the start check may hang the audit.
    expect(
      effects.runs
        .filter(({command}) => command === 'gh')
        .map(({options}) => options?.timeoutSeconds === undefined)
    ).toEqual([false, false, false]);
  });

  test('asks for a dispatch of a required check with no run when every check must exist', () => {
    const {context} = setup({
      heads: {[OLD_HEAD]: {runs: [build('success')]}},
      required: ['build', 'path-filtered'],
      wait: {exitCode: 0},
    });

    expect(
      readStartChecks(context, OLD_HEAD, {isEveryRowRequired: true}).problem
    ).toBe(
      `required check path-filtered has no run on the head; start one there (workflow_dispatch where its workflow allows it) before an accepted park can end. If nothing can start it, an accept cannot end an audit of this pull request: delete .gaia/local/protected/audit/accept-${OLD_HEAD}.json and run the audit again for a full audit`
    );
  });
});

describe('collectCi', () => {
  const failing = {
    heads: {[OLD_HEAD]: {runs: [checkRun('failure')]}},
    isUnfixed: true,
    wait: {exitCode: 4},
  };

  test('gives the first fix what failed on the reviewed head, and no later fix', async () => {
    const {context} = setup(failing);

    expect(await collectCi(context)).toMatchObject([
      {file: 'test', severity: 'Critical'},
    ]);
    expect(await collectCi(context)).toEqual([]);
  });

  test.each([
    ['green on the reviewed head', 0, 'green'],
    ['red there', 4, 'new-failures'],
  ])(
    'the last wait answers from the first when nothing was committed: %s',
    async (_, exitCode, kind) => {
      const {context, effects} = setup({...failing, wait: {exitCode}});

      await collectCi(context);

      await expect(waitForCi(context)).resolves.toMatchObject({kind});
      expect(
        effects.runs.filter(({args}) => args.includes('--until-green'))
      ).toHaveLength(1);
      expect(stageNames(effects.files, context.auditFolder)).toEqual([
        'Waiting for CI',
      ]);
    }
  );

  test('a green reviewed head does not answer for the commit a fix left', async () => {
    const {context, effects} = setup({isUnfixed: true, wait: {exitCode: 0}});

    await collectCi(context);
    context.state.fixes.push({
      after: NEW_HEAD,
      before: OLD_HEAD,
      isCommitted: true,
      label: 'review',
      outcome: 'committed',
      round: 1,
    });
    await waitForCi(context);

    expect(
      effects.runs.filter(({args}) => args.includes('--until-green'))
    ).toHaveLength(2);
  });

  test('hands a fix no failure the pull request did not cause', async () => {
    const {context} = setup({
      ...failing,
      heads: {...failing.heads, [BASE_TIP]: {runs: [checkRun('failure', '1')]}},
    });

    expect(await collectCi(context)).toEqual([]);
    await expect(waitForCi(context)).rejects.toThrow(
      'the pull request did not cause'
    );
  });

  test('collects nothing where the base branch requires no check, and the last wait parks', async () => {
    const {context} = setup({
      declared: [],
      isUnfixed: true,
      wait: {exitCode: 5},
    });

    expect(await collectCi(context)).toEqual([]);
    await expect(waitForCi(context)).rejects.toThrow(
      'the base branch requires no check'
    );
  });
});
