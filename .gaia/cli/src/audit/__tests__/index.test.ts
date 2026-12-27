import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {runAudit} from '../index.js';
import type {RunCall} from './fake-effects.js';
import {argvOf, fail, ok} from './fake-effects.js';
import {
  bashScript,
  captureOutput,
  eventsOf,
  HEAD,
  isCheckRunsRead,
  isGh,
  OPTIONS,
  output,
  parkCall,
  passingEffects,
  RECORD,
  recordOf,
  throwing,
} from './index-harness.js';

captureOutput();

describe('runAudit', () => {
  test('a refused preflight exits 2 before any model call or GitHub write', async () => {
    const effects = passingEffects((call) =>
      call.command === 'claude' ? ok('2.1.100\n') : undefined
    );

    await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(2);
    expect(output.stderr).toContain(
      'gaia audit: refused: claude 2.1.100; the audit needs 2.1.296 or later'
    );
    expect(effects.spawned).toEqual([]);
    expect(
      effects.runs.some((run) => run.command === 'gh' && run.args[0] === 'api')
    ).toBe(false);
  });

  test.each<
    [string, (call: RunCall) => ReturnType<typeof ok> | undefined, string]
  >([
    [
      'dirty tree',
      (call) =>
        call.args.includes('--untracked-files=no') ? ok(' M a') : undefined,
      'commit or discard tracked changes first',
    ],
    [
      'closed PR',
      (call) =>
        isGh(call, 'pr', 'view') ?
          ok(
            JSON.stringify({
              baseRefName: 'main',
              headRefOid: HEAD,
              id: 'PR',
              state: 'MERGED',
            })
          )
        : undefined,
      'PR 12 is not open',
    ],
    [
      'fork PR',
      (call) =>
        bashScript(call).includes('gaia_pr_is_cross_repository') ?
          ok()
        : undefined,
      'GAIA never audits a fork PR locally',
    ],
    [
      'stale head',
      (call) =>
        isGh(call, 'pr', 'view') ?
          ok(
            JSON.stringify({
              baseRefName: 'main',
              headRefOid: 'c'.repeat(40),
              id: 'PR',
              state: 'OPEN',
            })
          )
        : undefined,
      'push or pull first',
    ],
    [
      'red required check',
      (call) =>
        isCheckRunsRead(call) ?
          ok(JSON.stringify({id: 1, name: 'test', state: 'failure', url: ''}))
        : undefined,
      'required check test is red or cancelled on the head',
    ],
    [
      'pending required check',
      (call) =>
        isCheckRunsRead(call) ?
          ok(JSON.stringify({id: 1, name: 'test', state: null, url: ''}))
        : undefined,
      'required check test has not passed on the head yet',
    ],
    [
      'head whose checks gh cannot read',
      (call) => (isCheckRunsRead(call) ? fail('', 1) : undefined),
      "cannot read PR 12's required checks with gh",
    ],
  ])('refuses a %s', async (_title, override, message) => {
    const effects = passingEffects(override);

    await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(2);
    expect(output.stderr).toContain(message);
  });

  test.each(['{not json', JSON.stringify({specialist: ['a/**']})])(
    'only the default audit refuses a malformed path-class file, before any model call, naming --specialist and --loop: %s',
    async (signalFile) => {
      const effects = passingEffects();

      effects.files.set(
        '/main/.gaia/local/runs/feat/x/audit/2026-12-06T00-00-00.000Z/machinery/.gaia/audit/path-classes.json',
        signalFile
      );

      await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(2);
      expect(output.stderr).toContain('is not valid');
      expect(output.stderr).toContain('--specialist');
      expect(output.stderr).toContain('--loop');
      expect(effects.spawned).toEqual([]);

      output.stderr = '';

      await expect(
        runAudit(effects, {...OPTIONS, isSpecialist: true}, async () => {})
      ).resolves.toBe(0);

      await expect(
        runAudit(effects, {...OPTIONS, isLoop: true}, async () => {})
      ).resolves.toBe(0);
    }
  );

  test('refuses a --base that is not the pull request base', async () => {
    const effects = passingEffects();

    await expect(
      runAudit(effects, {...OPTIONS, baseBranch: 'dev'}, async () => {})
    ).resolves.toBe(2);
    expect(output.stderr).toContain("--base dev is not PR 12's base main");
  });

  test('normalizes the branch with the main checkout library, never the audited tree', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async () => {});

    expect(
      effects.runs.find((run) =>
        bashScript(run).includes('gaia_branch_normalize')
      )?.args
    ).toContain('/main/.gaia/scripts/branch-name-lib.sh');
  });

  test.each(['../../escape', '/abs/key'])(
    'refuses a branch key that leaves the runs folder: %s',
    async (key) => {
      const effects = passingEffects((call) =>
        bashScript(call).includes('gaia_branch_normalize') ?
          ok(`${key}\n`)
        : undefined
      );

      await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(2);
      expect(output.stderr).toContain('cannot normalize branch');
    }
  );

  test.each([
    [
      "a branch's own bundle",
      '/main/.claude/worktrees/x/.gaia/cli/gaia',
      '/main/.gaia/cli/gaia',
      "run the main checkout's own driver, /main/.gaia/cli/gaia, not /main/.claude/worktrees/x/.gaia/cli/gaia",
    ],
    [
      'a main checkout with no bundle',
      '/main/.gaia/cli/gaia',
      '',
      "run the main checkout's own driver, <main checkout>/.gaia/cli/gaia, not /main/.gaia/cli/gaia",
    ],
  ])(
    'refuses %s before any git, GitHub or model call',
    async (_name, driver, mainDriver, message) => {
      const effects = passingEffects();

      await expect(
        runAudit(effects, {...OPTIONS, driver, mainDriver}, async () => {})
      ).resolves.toBe(2);
      expect(output.stderr).toContain(`gaia audit: refused: ${message}`);
      expect(effects.runs).toEqual([]);
    }
  );

  test('a clean flow publishes clean and exits 0', async () => {
    const effects = passingEffects();

    await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(0);
    expect(recordOf(effects).verdict).toBe('clean');
    expect(JSON.parse(effects.files.get(RECORD) ?? '{}')).toMatchObject({
      driver: '/main/.gaia/cli/gaia',
    });
    expect(output.stdout).toBe(`audit clean head ${HEAD}\n`);
    expect(parkCall(effects)).toBeUndefined();
  });

  test('a run that moved files aside says where, in the comment and in its closing lines', async () => {
    const effects = passingEffects(({command}) =>
      command === 'find' ? ok('/audit/set-aside/a/notes.txt\n') : undefined
    );

    await runAudit(effects, OPTIONS, async () => {});

    expect(output.stdout).toContain('moved to `set-aside`');
    expect(
      [...effects.files].find(([file]) => file.endsWith('pr-comment.md'))?.[1]
    ).toContain('moved to `set-aside`');
  });

  test('the driver check fetches the default branch before the threat model merge base is read', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async () => {});

    const argvs = effects.runs.map((run) => argvOf(run).join(' '));
    const lastFetch = argvs.findLastIndex((argv) =>
      argv.includes(' fetch --no-tags origin main')
    );
    const threatModelBase = argvs.findIndex((argv) =>
      argv.endsWith(' merge-base HEAD origin/main')
    );

    expect(lastFetch).toBeGreaterThanOrEqual(0);
    expect(threatModelBase).toBeGreaterThan(lastFetch);
  });

  test('the record names a symlinked bundle as the merge gate does, not by its target', async () => {
    const effects = passingEffects();
    const target = '/main/.gaia/cli/dist/gaia';

    await runAudit(
      effects,
      {
        ...OPTIONS,
        driver: target,
        mainDriver: target,
        recordedDriver: '/main/.gaia/cli/gaia',
      },
      async () => {}
    );

    expect(JSON.parse(effects.files.get(RECORD) ?? '{}')).toMatchObject({
      driver: '/main/.gaia/cli/gaia',
    });
  });

  test('sources read to the end with no requirement in them warn on stderr too', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      session.state.sources = {
        captureRows: 29,
        droppedRows: 0,
        issues: [7],
        sessions: 2,
        usedPrDescription: true,
      };
    });
    expect(output.stderr).toContain(
      'gaia audit: No requirement found in 29 captured prompts, the PR description and 1 closing issue; the audit judged against the code alone.\n'
    );
  });

  test('a parking flow publishes the park and exits 3', async () => {
    const effects = passingEffects();
    const flow = throwing(
      new AuditStop('parked', 'the judge could not decide')
    );

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(3);
    expect(recordOf(effects)).toMatchObject({
      reason: 'the judge could not decide',
      verdict: 'parked',
    });
    expect(parkCall(effects)?.args).toEqual(
      expect.arrayContaining(['--detail', 'the judge could not decide'])
    );
  });

  test('an interrupted flow records interrupted, never parks and exits 4', async () => {
    const effects = passingEffects();
    const flow = throwing(new AuditStop('interrupted', 'rate limit'));

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(4);
    expect(recordOf(effects).verdict).toBe('interrupted');
    expect(parkCall(effects)).toBeUndefined();
    expect(output.stdout).toBe(`audit interrupted head ${HEAD}\n`);
  });

  test('an interrupted run names the CI run it left cancelled', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      session.state.ciLeftCancelled = ['99'];

      throw new AuditStop('interrupted', 'the driver received SIGTERM');
    });

    expect(recordOf(effects).reason).toBe(
      'the driver received SIGTERM; rerun GitHub Actions run(s) 99, which the audit cancelled and did not start again'
    );
  });

  test("an interrupted run records the earlier run's leftovers after its own", async () => {
    const effects = passingEffects();
    const own = {class: 'audit-x', line: 0, path: '-', summary: 'this run'};
    const earlier = {...own, summary: 'an earlier run'};

    await runAudit(effects, OPTIONS, async (session) => {
      session.state.leftovers.push(own);
      session.state.earlierLeftovers = [earlier, {...own}];

      throw new AuditStop('interrupted', 'rate limit');
    });

    expect(recordOf(effects)).toMatchObject({leftovers: [own, earlier]});
  });

  test('a driver error is still published as a park and exits 1', async () => {
    const effects = passingEffects();
    const flow = throwing(new TypeError('boom PLANTED-MARKER /private/a.ts'));

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(1);
    expect(recordOf(effects)).toMatchObject({
      reason: 'driver error: TypeError, details recorded locally',
      verdict: 'parked',
    });
    expect(parkCall(effects)).toBeDefined();

    // The raw message stays in the local event and on stderr, and nothing
    // else the run wrote or ran carries it.
    const published = [...effects.files]
      .filter(([file]) => !file.endsWith('events.jsonl'))
      .map(([, text]) => text);

    expect(published.length).toBeGreaterThan(0);
    expect(JSON.stringify([published, effects.runs])).not.toContain(
      'PLANTED-MARKER'
    );
    expect(eventsOf(effects)).toContain('PLANTED-MARKER');
    expect(output.stderr).toContain('PLANTED-MARKER');
  });
});
