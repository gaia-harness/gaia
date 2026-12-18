import {describe, expect, test, vi} from 'vitest';
import {requiredChecksProblem, settlePreAuditCi, waitForCi} from '../ci.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

vi.mock('../review.js', () => ({
  addFindings: (_context: unknown, source: string, raw: object[]) =>
    raw.map((entry, index) => ({...entry, id: `${source}#${index + 1}`})),
}));

const NEW_HEAD = 'b'.repeat(40);
const OLD_HEAD = 'a'.repeat(40);

type Heads = Record<string, {runs?: object[]; statuses?: object[]}>;

// Later reads of a head's check runs, one per read after the first.
type LaterRuns = Record<string, object[][]>;

const lines = (rows: object[] = []): string =>
  rows.map((row) => JSON.stringify(row)).join('\n');

// Answers a check-runs or statuses read; a head's check runs come from
// `laterRuns[sha]` on every read after its first.
const checkRowReader = (
  heads: Heads,
  laterRuns: LaterRuns
): ((endpoint: string) => object[] | undefined) => {
  const pending = Object.fromEntries(
    Object.entries(laterRuns).map(([sha, runs]) => [sha, [...runs]])
  );
  const reads = new Map<string, number>();

  return (endpoint) => {
    const sha = /commits\/([0-9a-f]+)\//.exec(endpoint)?.[1] ?? '';

    if (!endpoint.endsWith('check-runs')) return heads[sha]?.statuses;

    reads.set(sha, (reads.get(sha) ?? 0) + 1);

    return (reads.get(sha) ?? 0) > 1 ?
        (pending[sha]?.shift() ?? heads[sha]?.runs)
      : heads[sha]?.runs;
  };
};

const setup = (options: {
  heads?: Heads;
  laterRuns?: LaterRuns;
  required?: string[];
  wait: {exitCode: number; stderr?: string};
}): {context: FlowContext; effects: FakeEffects} => {
  const readCheckRows = checkRowReader(
    options.heads ?? {},
    options.laterRuns ?? {}
  );
  const effects = fakeEffects({
    onRun: (call: RunCall) => {
      if (call.command === 'git') return ok(`${NEW_HEAD}\n`);
      if (call.command === 'gh' && call.args[0] === 'pr') return ok('main\n');

      if (call.command === 'gh' && call.args[0] === 'run') {
        return ok(`${'line\n'.repeat(100)}boom`);
      }

      if (call.command === 'gh') {
        return ok(lines(readCheckRows(call.args[2] ?? '')));
      }

      if (call.args[0] === '-c') {
        return ok(
          JSON.stringify([...(options.required ?? ['test']), 'GAIA-Audit'])
        );
      }

      return call.args[0]?.endsWith('pr-wait-merge.sh') ?
          {
            exitCode: options.wait.exitCode,
            stderr: options.wait.stderr ?? '',
            stdout: '',
          }
        : ok();
    },
  });
  const context: FlowContext = {
    auditFolder: '/audit',
    base: 'base',
    briefFile: '/brief.md',
    call: async () => {
      throw new Error('no model call expected');
    },
    effects,
    hasRequirements: true,
    isMaintainerRepo: true,
    isUnattendedAutonomy: false,
    machineryRoot: '/machinery',
    mainRoot: '/main',
    pr: 7,
    preAuditHead: OLD_HEAD,
    root: '/tree',
    runFolder: '/run',
    state: emptyAuditState(),
    temporaryRoot: '/tmp-root',
  };

  return {context, effects};
};

const keepTimer = (): void => {};

// Fires each sleep at once and records its length.
const instantSleeps = (effects: FakeEffects): number[] => {
  const slept: number[] = [];

  effects.setTimer = (ms, callback) => {
    slept.push(ms);
    queueMicrotask(callback);

    return keepTimer;
  };

  return slept;
};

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

  test('blames a check that passed before and fails now', async () => {
    const {context, effects} = setup({
      heads: {
        [NEW_HEAD]: {runs: [checkRun('failure')]},
        [OLD_HEAD]: {runs: [checkRun('success', '1')]},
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

  test('lists a check already red before the audit and returns green', async () => {
    const {context} = setup({
      heads: {
        [NEW_HEAD]: {runs: [checkRun('failure')]},
        [OLD_HEAD]: {runs: [checkRun('failure', '1')]},
      },
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect(context.state.ciPreexisting).toEqual(['test']);
  });

  describe('a check already red before the audit, with another still running', () => {
    const redBefore = {
      [OLD_HEAD]: {
        runs: [
          checkRun('failure', '1'),
          {...checkRun('success', '1'), name: 'build'},
        ],
      },
    };

    test('waits for the running check and blames it when it fails', async () => {
      const {context, effects} = setup({
        heads: {
          ...redBefore,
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
      expect(context.state.ciPreexisting).toEqual(['test']);
    });

    test('returns green only once the running check passes', async () => {
      const {context, effects} = setup({
        heads: {
          ...redBefore,
          [NEW_HEAD]: {runs: [checkRun('failure'), build(null)]},
        },
        laterRuns: {[NEW_HEAD]: [[checkRun('failure'), build('success')]]},
        required: ['test', 'build'],
        wait: {exitCode: 4},
      });
      const slept = instantSleeps(effects);

      await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
      expect(slept).toHaveLength(1);
    });

    test('parks when the running check never finishes within the bound', async () => {
      const {context, effects} = setup({
        heads: {
          ...redBefore,
          [NEW_HEAD]: {runs: [checkRun('failure'), build(null)]},
        },
        required: ['test', 'build'],
        wait: {exitCode: 4},
      });
      const slept = instantSleeps(effects);

      await expect(waitForCi(context)).rejects.toMatchObject({
        isUnfinishedOnly: true,
        message: 'CI did not finish',
        verdict: 'parked',
      });
      expect(slept.length * 30).toBe(45 * 60);
    });
  });

  test('blames a check that was only cancelled before the audit', async () => {
    const {context} = setup({
      heads: {
        [NEW_HEAD]: {runs: [checkRun('failure')]},
        [OLD_HEAD]: {runs: [checkRun('cancelled', '1')]},
      },
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).resolves.toMatchObject({
      kind: 'new-failures',
    });
    expect(context.state.ciPreexisting).toEqual([]);
  });

  test('blames a check that failed then passed on a rerun before the audit', async () => {
    const {context} = setup({
      heads: {
        [NEW_HEAD]: {runs: [checkRun('failure')]},
        [OLD_HEAD]: {
          runs: [
            {...checkRun('success', '2'), id: 20},
            {...checkRun('failure', '1'), id: 10},
          ],
        },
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
        [NEW_HEAD]: {statuses: [{name: 'test', state: 'failure', url: ''}]},
        [OLD_HEAD]: {statuses: [{name: 'test', state: 'success', url: ''}]},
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

const preAuditReads = (effects: FakeEffects): number =>
  effects.runs.filter(
    ({args, command}) =>
      command === 'gh' &&
      (args[2] ?? '').includes(`commits/${OLD_HEAD}/check-runs`)
  ).length;

describe('requiredChecksProblem', () => {
  test('judges a commit status by its newest post, and does not wait for a check with no run', () => {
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

    expect(requiredChecksProblem(context, OLD_HEAD)).toBeUndefined();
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
      requiredChecksProblem(context, OLD_HEAD, {isEveryRowRequired: true})
    ).toBe(
      `required check path-filtered has no run on the head; start one there (workflow_dispatch where its workflow allows it) before an accepted park can end. If nothing can start it, an accept cannot end an audit of this pull request: delete .gaia/local/protected/audit/accept-${OLD_HEAD}.json and run the audit again for a full audit`
    );
  });
});

describe('settlePreAuditCi', () => {
  test('waits for a required check still running at the pre-audit head, once', async () => {
    const {context, effects} = setup({
      heads: {[OLD_HEAD]: {runs: [build(null)]}},
      laterRuns: {[OLD_HEAD]: [[build(null)], [build('failure')]]},
      required: ['build'],
      wait: {exitCode: 0},
    });
    const slept = instantSleeps(effects);

    await settlePreAuditCi(context);
    await settlePreAuditCi(context);

    expect(slept).toEqual([30_000, 30_000]);
    expect(preAuditReads(effects)).toBe(3);
  });

  test('times the pre-audit wait under the same row as the final CI wait', async () => {
    const {context, effects} = setup({wait: {exitCode: 0}});

    await settlePreAuditCi(context);
    await waitForCi(context);

    expect(stageNames(effects.files, context.auditFolder)).toEqual([
      'Waiting for CI',
      'Waiting for CI',
    ]);
  });

  test('does not wait for a required check with no run at the pre-audit head', async () => {
    const {context, effects} = setup({wait: {exitCode: 0}});
    const slept = instantSleeps(effects);

    await settlePreAuditCi(context);

    expect(slept).toEqual([]);
    expect(preAuditReads(effects)).toBe(1);
  });
});
