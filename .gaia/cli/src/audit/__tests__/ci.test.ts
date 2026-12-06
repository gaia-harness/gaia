import {describe, expect, test, vi} from 'vitest';
import {waitForCi} from '../ci.js';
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

const lines = (rows: object[] = []): string =>
  rows.map((row) => JSON.stringify(row)).join('\n');

const setup = (options: {
  heads?: Heads;
  wait: {exitCode: number; stderr?: string};
}): {context: FlowContext; effects: FakeEffects} => {
  const heads = options.heads ?? {};
  const effects = fakeEffects({
    onRun: (call: RunCall) => {
      if (call.command === 'git') return ok(`${NEW_HEAD}\n`);
      if (call.command === 'gh' && call.args[0] === 'pr') return ok('main\n');

      if (call.command === 'gh' && call.args[0] === 'run') {
        return ok(`${'line\n'.repeat(100)}boom`);
      }

      if (call.command === 'gh') {
        const endpoint = call.args[2] ?? '';
        const sha = /commits\/([0-9a-f]+)\//.exec(endpoint)?.[1] ?? '';
        const rows =
          endpoint.endsWith('check-runs') ?
            heads[sha]?.runs
          : heads[sha]?.statuses;

        return ok(lines(rows));
      }

      if (call.args[0] === '-c') {
        return ok(JSON.stringify(['test', 'GAIA-Audit']));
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
  };

  return {context, effects};
};

const checkRun = (conclusion: string, id = '99'): object => ({
  name: 'test',
  state: conclusion,
  url: `https://github.com/o/r/actions/runs/${id}/job/1`,
});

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
  });

  test('blames a check that passed before and fails now', async () => {
    const {context} = setup({
      heads: {
        [NEW_HEAD]: {runs: [checkRun('failure')]},
        [OLD_HEAD]: {runs: [checkRun('success', '1')]},
      },
      wait: {exitCode: 4},
    });
    const result = await waitForCi(context);

    expect(result.kind).toBe('new-failures');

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
    [5, 'CI did not finish'],
    [3, 'the base branch conflicts with the pull request'],
    [6, 'closed'],
    [2, 'refused'],
  ])('parks on wait exit %i', async (exitCode, text) => {
    const {context} = setup({wait: {exitCode, stderr: 'refused'}});

    await expect(waitForCi(context)).rejects.toMatchObject({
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
      verdict: 'parked',
    });
  });
});
