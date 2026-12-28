import {describe, expect, test} from 'vitest';
import {waitForCi} from '../ci.js';
import {instantSleeps, NEW_HEAD, setup} from './ci-fixture.js';

const checkRun = (conclusion: null | string, name = 'test'): object => ({
  name,
  state: conclusion,
  url: 'https://github.com/o/r/actions/runs/99/job/1',
});

const staleAuditStatus = {name: 'GAIA-Audit', state: 'failure', url: ''};

describe('waitForCi, after the wait script reports a failure', () => {
  test('is green when only the GAIA-Audit status an earlier run left failed the wait', async () => {
    const {context} = setup({
      heads: {
        [NEW_HEAD]: {
          runs: [checkRun('success')],
          statuses: [staleAuditStatus],
        },
      },
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
  });

  test('parks when the failed required check is one the audit cannot name', async () => {
    const {context} = setup({
      failingNow: '1\n',
      heads: {[NEW_HEAD]: {runs: [checkRun('success')]}},
      wait: {exitCode: 4},
    });

    context.state.ciNotOurs = ['test: it also fails on the base branch'];

    await expect(waitForCi(context)).rejects.toMatchObject({
      message: expect.stringContaining(
        'a required check failed that the audit could not name'
      ) as string,
      verdict: 'parked',
    });
    expect(context.state.ciNotOurs).toEqual([]);
  });

  test('waits again when no required check is failing by the time it looks', async () => {
    const {context} = setup({
      failingNow: '0\n',
      heads: {[NEW_HEAD]: {runs: [checkRun('success')]}},
      wait: {exitCode: 4, laterExitCode: 0},
    });

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
  });

  test('waits again only once for a failure it cannot find', async () => {
    const {context, effects} = setup({
      failingNow: '0\n',
      heads: {[NEW_HEAD]: {runs: [checkRun('success')]}},
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).rejects.toMatchObject({
      verdict: 'parked',
    });
    expect(
      effects.runs.filter(({args}) => args[0]?.endsWith('pr-wait-merge.sh'))
    ).toHaveLength(2);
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
        heads: {
          [NEW_HEAD]: {
            runs: [checkRun('success')],
            statuses: [staleAuditStatus],
          },
        },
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

  test.each([
    ['a check to finish', checkRun(null, 'build')],
    ['GitHub to judge the merge', checkRun('success', 'build')],
  ])('ends the wait for %s once the audit is stopped', async (_, second) => {
    const {context, effects} = setup({
      heads: {
        [NEW_HEAD]: {
          runs: [checkRun('success'), second],
          statuses: [staleAuditStatus],
        },
      },
      mergeable: ['UNKNOWN'],
      required: ['test', 'build'],
      wait: {exitCode: 4},
    });
    const slept = instantSleeps(effects);

    effects.isStopped = () => slept.length > 0;

    await expect(waitForCi(context)).rejects.toMatchObject({
      verdict: 'interrupted',
    });
    expect(slept).toHaveLength(1);
  });
});
