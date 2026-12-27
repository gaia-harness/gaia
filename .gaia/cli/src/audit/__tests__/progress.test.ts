import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import type {AuditFlow} from '../index.js';
import {runAudit} from '../index.js';
import {stageOf} from '../progress.js';
import type {FakeEffects} from './fake-effects.js';
import {argvOf, fail, flushMacrotask} from './fake-effects.js';
import {
  callSpec,
  captureOutput,
  HEAD,
  OPTIONS,
  output,
  passingEffects,
} from './index-harness.js';

captureOutput();

// Every audit status the run posted, in order: the progress ones and the
// verdict's, or one context's alone.
const statusPosts = (
  effects: FakeEffects,
  context?: 'GAIA-Audit' | 'GAIA-Audit progress'
): {description: string; sha: string; state: string}[] =>
  effects.runs
    .map(argvOf)
    .filter(
      (argv) =>
        argv[0] === 'gh' &&
        argv[1] === 'api' &&
        argv.some((arg) =>
          context === undefined ?
            arg.startsWith('context=GAIA-Audit')
          : arg === `context=${context}`
        )
    )
    .map((argv) => {
      const field = (name: string): string =>
        argv
          .find((arg) => arg.startsWith(`${name}=`))
          ?.slice(name.length + 1) ?? '';

      return {
        description: field('description'),
        sha:
          argv
            .find((arg) => arg.includes('/statuses/'))
            ?.split('/')
            .at(-1) ?? '',
        state: field('state'),
      };
    });

const announceChecks: AuditFlow = async (session) => {
  session.stage('Checks');
};

describe('progress', () => {
  test.each([
    ['Review', 'Review'],
    ['Judge: the parser drops a row', 'Judge'],
    ['Fix, round 2 (second pass)', 'Fixing'],
    ['Review (retry)', 'Review'],
  ])('%j is the %j stage', (label, stage) => {
    expect(stageOf(label)).toBe(stage);
  });

  test('each new stage posts a pending status before the verdict replaces it', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      await session.call({...callSpec('judge'), label: 'Judge: a finding'});
      await session.call({...callSpec('judge-2'), label: 'Judge: another'});
      session.stage('Checks');
    });

    expect(
      statusPosts(effects).map(({sha, state: posted}) => [posted, sha])
    ).toEqual([
      ['pending', HEAD],
      ['pending', HEAD],
      ['success', HEAD],
      ['success', HEAD],
    ]);
    // The CI wait holds on a pending GAIA-Audit, so only the verdict uses it.
    expect(
      statusPosts(effects, 'GAIA-Audit').map(({state: posted}) => posted)
    ).toEqual(['success']);
    expect(
      statusPosts(effects, 'GAIA-Audit progress').map(
        ({state: posted}) => posted
      )
    ).toEqual(['pending', 'pending', 'success']);
    expect(statusPosts(effects)[0]?.description).toMatch(
      /^Judge · 0 min · \$\d+\.\d{2}$/u
    );
    expect(
      [...effects.files.values()].join('\n').match(/"kind":"stage"/gu)
    ).toHaveLength(2);
  });

  test('the status names the model of the call at work, and none while no model works', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      const fix = {...callSpec('fixer'), label: 'Fix'};

      effects.files.set(
        `${session.preflight.machineryRoot}/.claude/agents/security-test-writer.md`,
        '---\nname: security-test-writer\nmodel: haiku\n---\nWrite it.'
      );

      await session.call({...fix, model: 'sonnet'});
      await flushMacrotask();
      await session.call({...fix, model: 'opus', step: 'fixer-2'});
      await flushMacrotask();
      await session.call({
        ...fix,
        agent: 'security-test-writer',
        step: 'fixer-3',
      });
      await flushMacrotask();
      session.stage('Checks');
    });

    expect(
      statusPosts(effects, 'GAIA-Audit progress')
        .filter(({state: posted}) => posted === 'pending')
        .map(({description}) => description.split(' · ', 1)[0])
    ).toEqual(['Fixing (Sonnet)', 'Fixing (Opus)', 'Fixing (Haiku)', 'Checks']);
  });

  test('an interrupted run leaves no pending status behind', async () => {
    const effects = passingEffects();

    await expect(
      runAudit(effects, OPTIONS, async (session) => {
        session.stage('Checks');

        throw new AuditStop('interrupted', 'the driver received SIGINT');
      })
    ).resolves.toBe(4);
    expect(statusPosts(effects)).toEqual([
      expect.objectContaining({sha: HEAD, state: 'pending'}),
      {
        description: 'audit ended without a verdict on this commit',
        sha: HEAD,
        state: 'error',
      },
    ]);
  });

  test('a head the host refused a pending status on gets no later status from progress', async () => {
    const effects = passingEffects(undefined, (call) =>
      argvOf(call).includes('state=pending') ?
        fail('no such commit')
      : undefined
    );

    await runAudit(effects, OPTIONS, async (session) => {
      session.stage('Checks');

      throw new AuditStop('interrupted', 'rate limit');
    });
    expect(statusPosts(effects).map(({state: posted}) => posted)).toEqual([
      'pending',
    ]);
  });

  test('stages announced while a post is in flight collapse into the newest', async () => {
    let isFirstPending = true;
    const effects = passingEffects(undefined, (call) => {
      if (!argvOf(call).includes('state=pending') || !isFirstPending) {
        return undefined;
      }

      isFirstPending = false;

      return 'pending';
    });

    await runAudit(effects, OPTIONS, async (session) => {
      session.stage('Review');
      session.stage('Judge');
      session.stage('Checks');
      effects.killGroup(effects.liveRuns[0] ?? 0, 'SIGKILL');
      // Every queued microtask runs first, however many hops the post takes.
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    });
    expect(
      statusPosts(effects)
        .filter(({state: posted}) => posted === 'pending')
        .map(({description}) => description.split(' ', 1)[0])
    ).toEqual(['Review', 'Checks']);
  });

  test('the shown minutes go on during one long stage, and stop with the run', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      session.stage('Waiting for CI');

      for (let minute = 0; minute < 12; minute += 1) {
        await flushMacrotask();
        effects.advance(60_000);
      }

      await flushMacrotask();
    });
    effects.advance(60 * 60_000);
    await flushMacrotask();

    expect(
      statusPosts(effects, 'GAIA-Audit progress')
        .filter(({state: posted}) => posted === 'pending')
        .map(({description}) => description.split(' · ', 2)[1])
    ).toEqual(['0 min', '5 min', '10 min']);
  });

  test('a run that cannot record its stop posts no more status and removes the child settings', async () => {
    const effects = passingEffects();
    const append = effects.appendFile;
    let isDiskFull = false;

    effects.appendFile = (file, text) => {
      if (isDiskFull && file.endsWith('events.jsonl')) {
        throw new Error('no space left on device');
      }

      append(file, text);
    };

    await runAudit(effects, OPTIONS, async (session) => {
      session.stage('Checks');
      await flushMacrotask();
      isDiskFull = true;

      throw new Error('the stage failed');
    }).catch(() => undefined);
    effects.advance(60 * 60_000);
    await flushMacrotask();

    expect(isDiskFull).toBe(true);
    expect(statusPosts(effects, 'GAIA-Audit progress')).toHaveLength(1);
    expect(effects.runs.map(argvOf)).toContainEqual([
      'rm',
      '-f',
      expect.stringMatching(/write-settings\.json$/u),
      expect.stringMatching(/read-only-settings\.json$/u),
    ]);
  });

  test('stage lines reach stderr only with --progress', async () => {
    await runAudit(passingEffects(), OPTIONS, announceChecks);
    expect(output.stderr).not.toContain('gaia audit: Checks');

    await runAudit(
      passingEffects(),
      {...OPTIONS, isProgress: true},
      announceChecks
    );
    expect(output.stderr).toContain('gaia audit: Checks · 0 min · $0.00\n');
  });
});
