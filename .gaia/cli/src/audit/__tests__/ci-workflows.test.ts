/** The workflows a ruleset requires, in the audit's reads of CI. */
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isNoneFailingNow} from '../ci-required.js';
import {readStartChecks} from '../ci-start.js';
import type {CiReadContext} from '../ci-workflows.js';
import {waitForCi} from '../ci.js';
import {realEffects} from '../effects.js';
import {instantSleeps, NEW_HEAD, setup} from './ci-fixture.js';

const WORKFLOW = 'acme/shared/.github/workflows/scan.yml';

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));

const workflowRun = (conclusion: null | string): object => ({
  app: 'github-actions',
  completed_at: conclusion === null ? null : '2026-01-01T00:02:00Z',
  id: 99,
  name: WORKFLOW,
  started_at: '2026-01-01T00:01:00Z',
  state: conclusion,
  status: conclusion === null ? 'in_progress' : 'completed',
  url: 'https://github.com/o/r/actions/runs/99',
});

const passedCheck = {
  name: 'test',
  state: 'success',
  url: 'https://github.com/o/r/actions/runs/1/job/1',
};

// A check suite in GitHub's GraphQL shape.
const suite = (host: string, conclusion: string): object => ({
  conclusion,
  status: 'COMPLETED',
  workflowRun: {
    createdAt: '2026-01-01T00:01:00Z',
    databaseId: 99,
    event: 'pull_request',
    file: {path: '.github/workflows/scan.yml', repositoryName: host},
    updatedAt: '2026-01-01T00:02:00Z',
    url: 'https://github.com/o/r/actions/runs/99',
  },
});

describe('waitForCi, with a workflow a ruleset requires', () => {
  test('takes its failure as a finding, with the log of every job that failed', async () => {
    const {context} = setup({
      failingNow: '0\n',
      heads: {[NEW_HEAD]: {runs: [passedCheck]}},
      log: 'test\tleaked key',
      requiredWorkflows: {[WORKFLOW]: [workflowRun('failure')]},
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).resolves.toMatchObject({
      findings: [
        {
          failureScenario: 'test\tleaked key',
          file: WORKFLOW,
          severity: 'Critical',
        },
      ],
      kind: 'new-failures',
    });
  });

  test('takes one finding for a workflow that is required twice', async () => {
    const {context} = setup({
      declared: [WORKFLOW],
      failingNow: '0\n',
      heads: {[NEW_HEAD]: {runs: [passedCheck]}},
      log: 'test\tleaked key',
      requiredWorkflows: {[WORKFLOW]: [workflowRun('failure')]},
      wait: {exitCode: 4},
    });

    await expect(waitForCi(context)).resolves.toMatchObject({
      findings: [{file: WORKFLOW}],
    });
  });

  test('does not call a base branch that requires only a workflow one that requires nothing', async () => {
    const {context} = setup({
      declared: [],
      requiredWorkflows: {[WORKFLOW]: []},
      wait: {exitCode: 5},
    });

    await expect(waitForCi(context)).rejects.toMatchObject({
      message: expect.stringContaining('CI did not finish') as string,
      verdict: 'parked',
    });
  });
});

describe('waitForCi, where GitHub offers the repository no required checks', () => {
  test("hands a fix the failure of GAIA's own CI job", async () => {
    const {context} = setup({
      declared: ['test'],
      failingNow: '1\n',
      heads: {
        [NEW_HEAD]: {
          runs: [
            {...passedCheck, id: 1, state: 'failure'},
            {...passedCheck, id: 2, name: 'Run Chromatic', state: 'failure'},
          ],
        },
      },
      isStandIn: true,
      wait: {exitCode: 4},
    });
    const result = await waitForCi(context);

    expect(result).toMatchObject({findings: [{file: 'test'}]});
  });

  test('goes on without CI, and logs it, in a project with none of the jobs', async () => {
    const {context, effects} = setup({
      declared: [],
      isStandIn: true,
      wait: {exitCode: 5},
    });

    await expect(waitForCi(context)).resolves.toEqual({kind: 'green'});
    expect([...effects.files.values()].join('\n')).toContain('ci-not-read');
  });

  test('parks there when GitHub never says the pull request is mergeable', async () => {
    const {context, effects} = setup({
      declared: [],
      isStandIn: true,
      mergeable: ['UNKNOWN'],
      wait: {exitCode: 5},
    });

    instantSleeps(effects);

    await expect(waitForCi(context)).rejects.toMatchObject({
      message: expect.stringContaining('conflicts with the base') as string,
      verdict: 'parked',
    });
  });
});

// Over the wait script's own library, with `gh` answering in GitHub's shape.
describe('readStartChecks and isNoneFailingNow', () => {
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'ci-workflows-'));
    mkdirSync(path.join(folder, 'bin'));
    writeFileSync(
      path.join(folder, 'bin/gh'),
      [
        '#!/usr/bin/env bash',
        'arguments="$*"; filter=.',
        'while [ "$#" -gt 0 ]; do [ "$1" = --jq ] && filter="$2"; shift; done',
        'case "$arguments" in',
        "  'pr view '*) file=pr ;;",
        "  'pr checks '*' --required '*) exit 1 ;;",
        "  'pr checks '*) file=pr-checks ;;",
        "  'api repos/{owner}/{repo} '*) echo o/r; exit ;;",
        "  'api repos/o/r '*) echo main; exit ;;",
        `  *'repos/o/r/contents/.github/workflows/tests.yml'*) cat "${folder}/tests.yml"; exit ;;`,
        "  'api graphql '*) file=runs ;;",
        "  'api repositories/5 '*) file=host ;;",
        "  *'/check-runs '*) file=check-runs ;;",
        "  *'/statuses '*) file=statuses ;;",
        "  *'/rules/branches/'*) file=rules ;;",
        "  *'/branches/'*) file=protection ;;",
        '  *) exit 1 ;;',
        'esac',
        `[ ! -f "${folder}/$file.error" ] || { cat "${folder}/$file.error"; exit 1; }`,
        `jq -rc "$filter" "${folder}/$file.json"`,
        '',
      ].join('\n')
    );
    chmodSync(path.join(folder, 'bin/gh'), 0o755);
    vi.stubEnv('PATH', `${folder}/bin:${process.env.PATH}`);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(folder, {force: true, recursive: true});
  });

  test.each<[string, object[], object]>([
    [
      'a run that passed',
      [suite('acme/shared', 'SUCCESS')],
      {
        ciBefore: [
          {
            completedAt: '2026-01-01T00:02:00.000Z',
            startedAt: '2026-01-01T00:01:00.000Z',
          },
        ],
      },
    ],
    [
      'a run that failed',
      [suite('acme/shared', 'FAILURE')],
      {
        problem: expect.stringContaining(
          `required check ${WORKFLOW} is red`
        ) as string,
      },
    ],
    [
      "only a run of the repository's own workflow at that path",
      [suite('o/r', 'SUCCESS')],
      {
        problem: expect.stringContaining(
          `required check ${WORKFLOW} has no run on the head`
        ) as string,
      },
    ],
  ])('%s', (_name, suites, expected) => {
    const answers = {
      'check-runs': {check_runs: []},
      host: {full_name: 'acme/shared'},
      pr: {baseRefName: 'main'},
      protection: {},
      rules: [
        {
          parameters: {
            workflows: [{path: '.github/workflows/scan.yml', repository_id: 5}],
          },
          type: 'workflows',
        },
      ],
      runs: {
        data: {
          repository: {
            nameWithOwner: 'o/r',
            object: {checkSuites: {nodes: suites}},
          },
        },
      },
      statuses: [],
    };

    for (const [file, answer] of Object.entries(answers)) {
      writeFileSync(path.join(folder, `${file}.json`), JSON.stringify(answer));
    }

    expect(
      readStartChecks(
        {effects: realEffects, machineryRoot: REPO_ROOT, pr: 7, root: folder},
        NEW_HEAD,
        {isEveryRowRequired: true}
      )
    ).toEqual(expected);
  });

  const onFreePlan = (vitest: string): CiReadContext => {
    const answers = {
      'check-runs': {
        check_runs: [
          ['Vitest and Playwright', vitest],
          ['Run Chromatic', 'failure'],
        ].map(([name, conclusion], id) => ({
          app: {slug: 'github-actions'},
          completed_at: '2026-01-01T00:02:00Z',
          conclusion,
          details_url: 'https://github.com/o/r/actions/runs/1/job/1',
          id,
          name,
          started_at: '2026-01-01T00:01:00Z',
          status: 'completed',
        })),
      },
      pr: {baseRefName: 'main'},
      'pr-checks': [
        {
          bucket: vitest === 'success' ? 'pass' : 'fail',
          name: 'Vitest and Playwright',
        },
        {bucket: 'fail', name: 'Run Chromatic'},
      ],
      protection: {protection: {required_status_checks: {contexts: []}}},
      statuses: [],
    };

    for (const [file, answer] of Object.entries(answers)) {
      writeFileSync(path.join(folder, `${file}.json`), JSON.stringify(answer));
    }

    writeFileSync(
      path.join(folder, 'rules.error'),
      '{"message":"Upgrade to GitHub Pro or make this repository public to enable this feature.","status":"403"}'
    );
    writeFileSync(
      path.join(folder, 'tests.yml'),
      'on: pull_request\njobs:\n  one:\n    name: Vitest and Playwright\n'
    );

    return {
      effects: realEffects,
      machineryRoot: REPO_ROOT,
      pr: 7,
      root: folder,
    };
  };

  test("holds GAIA's own CI jobs, and no other check, to have passed where GitHub offers no required checks", () => {
    const passed = onFreePlan('success');

    expect(
      readStartChecks(passed, NEW_HEAD, {isEveryRowRequired: true})
    ).toEqual({ciBefore: [expect.anything()]});
    expect(isNoneFailingNow(passed)).toBe(true);

    const failed = onFreePlan('failure');

    expect(
      readStartChecks(failed, NEW_HEAD, {isEveryRowRequired: true}).problem
    ).toContain('required check Vitest and Playwright is red');
    expect(isNoneFailingNow(failed)).toBe(false);
  });

  test('refuses where the rules are refused for another reason', () => {
    const context = onFreePlan('success');

    writeFileSync(
      path.join(folder, 'rules.error'),
      '{"message":"Resource not accessible by personal access token","status":"403"}'
    );

    expect(readStartChecks(context, NEW_HEAD).problem).toContain(
      'cannot read PR 7'
    );
  });
});
