import {describe, expect, test, vi} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {runAudit} from '../index.js';
import {publishVerdict} from '../publish.js';
import {readRunEntries, recordRunStart} from '../run-record.js';
import {runsLines} from '../run-tally.js';
import {appendEvent, timeStage} from '../state.js';
import {CALL} from './cost-world.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {
  captureOutput,
  HEAD,
  isCheckRunsRead,
  OPTIONS,
  output,
  passingEffects,
  RECORD,
  throwing,
} from './index-harness.js';
import {contextFor, githubAt, summary} from './publish-world.js';

captureOutput();

const MINUTE = 60_000;

const CHECK_TIMES = {
  completed_at: '2026-12-05T23:50:00.000Z',
  started_at: '2026-12-05T23:40:00.000Z',
};

describe('the run record', () => {
  test('keeps an entry for each run, a rerun on the same head included, and none for a refused one', async () => {
    let isRefused = false;
    const effects = passingEffects((call) => {
      if (isCheckRunsRead(call)) {
        return ok(
          JSON.stringify({
            id: 1,
            name: 'test',
            state: 'success',
            url: '',
            ...CHECK_TIMES,
          })
        );
      }

      if (call.args.includes('--shortstat')) {
        return ok(' 2 files changed, 10 insertions(+), 3 deletions(-)\n');
      }

      return isRefused && call.command === 'claude' ?
          ok('2.1.100\n')
        : undefined;
    });

    await runAudit(
      effects,
      OPTIONS,
      throwing(new AuditStop('parked', 'a Major was left open'))
    );
    effects.advance(MINUTE);
    await runAudit(effects, OPTIONS, async (session) => {
      // A default audit that escalated.
      session.state.route = 'specialist';
      session.state.tier = {
        ancestor: HEAD,
        isSpecialistSeed: false,
        paths: [],
        priorFindings: [],
        reason: '',
        tier: 'delta',
      };
      await timeStage(
        {
          auditFolder: session.preflight.auditFolder,
          effects,
          state: session.state,
        },
        'Waiting for CI',
        () => {
          effects.advance(2 * MINUTE);
        }
      );
    });
    isRefused = true;
    await runAudit(effects, OPTIONS, async () => {});

    expect(readRunEntries({effects, mainRoot: '/main'})).toEqual([
      expect.objectContaining({
        audit: 'default',
        changed_lines: 13,
        ci_before: [CHECK_TIMES],
        head: HEAD,
        requested_audit: 'default',
        verdict: 'parked',
      }),
      expect.objectContaining({
        audit: 'specialist',
        ci_wait_seconds: 120,
        head: HEAD,
        requested_audit: 'default',
        tier: 'delta',
        verdict: 'clean',
        wall_seconds: 120,
      }),
    ]);
  });

  test('a run that never reached its publish stays on record as interrupted, with no cost', async () => {
    const effects = passingEffects();
    let lines: string[] = [];

    // What a kill at this point would leave behind.
    await runAudit(effects, OPTIONS, async () => {
      lines = runsLines({effects, mainRoot: '/main'}, 12);
    });

    expect(lines[0]).toBe(
      'Runs on this pull request, on this machine: 1 (1 not clean, 1 of them with no recorded end), at least $0.00, at least 0m00s'
    );
  });

  test('a run whose history cannot be written still audits and publishes', async () => {
    const effects = passingEffects();
    const {appendFile, files} = effects;

    effects.appendFile = (filePath, text) => {
      if (filePath.endsWith('runs.jsonl')) throw new Error('permission denied');

      appendFile(filePath, text);
    };

    // Read before the publish, which prints the same line for its own appends.
    let stderrAtStart = '';

    await runAudit(effects, OPTIONS, async () => {
      stderrAtStart = output.stderr;
    });

    expect(JSON.parse(files.get(RECORD) ?? '{}')).toMatchObject({
      verdict: 'clean',
    });
    expect(stderrAtStart).toContain(
      'gaia audit: the run history was not written: Error: permission denied\n'
    );
  });

  test('a record folder that cannot be written stops the run before its flow', async () => {
    const effects = passingEffects((call) =>
      call.command === 'test' && call.args[0] === '-w' ? fail() : undefined
    );
    const flow = vi.fn(async () => {});

    await expect(runAudit(effects, OPTIONS, flow)).rejects.toThrow(
      'the audit record folder cannot be written'
    );
    expect(flow).not.toHaveBeenCalled();
  });

  let isLogRefused = false;

  test.each<
    [
      string,
      (filePath: string, text: string) => boolean,
      [boolean, string, string],
    ]
  >([
    [
      'the clean record cannot be written',
      (filePath, text) =>
        filePath === RECORD && text.includes('"verdict": "clean"'),
      [false, 'parked', 'parked'],
    ],
    [
      'the history cannot be appended to',
      (filePath) => filePath.endsWith('runs.jsonl'),
      [true, 'clean', 'interrupted'],
    ],
    [
      'no log can be appended to once the clean record is written',
      (filePath, text) => {
        isLogRefused ||=
          filePath.endsWith('runs.jsonl') && text.includes('"clean"');

        return isLogRefused && filePath.endsWith('.jsonl');
      },
      [true, 'clean', 'parked'],
    ],
  ])(
    'the history never outruns the verdict record when %s',
    (_title, isRefused, outcome) => {
      const effects = fakeEffects({onRun: githubAt(HEAD)});
      const context = contextFor(effects);
      const {appendFile, files, writeFile} = effects;

      recordRunStart(context, HEAD);

      effects.appendFile = (filePath, text) => {
        if (isRefused(filePath, text)) throw new Error('disk full');

        appendFile(filePath, text);
      };

      effects.writeFile = (filePath, text) => {
        if (isRefused(filePath, text)) throw new Error('disk full');

        writeFile(filePath, text);
      };

      let isPublished = true;

      try {
        publishVerdict(context, summary());
      } catch {
        isPublished = false;
      }

      const record = JSON.parse(files.get(RECORD) ?? '{}') as {
        verdict?: string;
      };

      expect([
        isPublished,
        record.verdict,
        readRunEntries({effects, mainRoot: '/main'})[0]?.verdict,
      ]).toEqual(outcome);
    }
  );

  test('the tally adds up a parked run, a rerun on its head and a clean run', () => {
    const effects = fakeEffects({onRun: githubAt(HEAD)});
    const runs = [
      {costUsd: 4.5, verdict: 'parked', wallSeconds: 600},
      {costUsd: 1.25, verdict: 'interrupted', wallSeconds: 65},
      {costUsd: 6, verdict: 'clean', wallSeconds: 1200},
    ] as const;

    for (const [index, {costUsd, verdict, wallSeconds}] of runs.entries()) {
      const context = {
        ...contextFor(effects),
        auditFolder: `/main/.gaia/local/runs/feat/x/audit/${index}`,
        run: {
          requested_audit: 'default' as const,
          started_at: effects.now().toISOString(),
        },
      };

      recordRunStart(context, HEAD);
      effects.advance(wallSeconds * 1000);
      publishVerdict(
        context,
        summary({
          calls: [
            {
              cliCostUsd: 0,
              exitCode: 0,
              kind: 'review',
              label: 'Review',
              model: 'm',
              sessionId: `session-${index}`,
              step: 'review',
              usageByModel: {},
              wallSeconds: 1,
            },
          ],
          pricedCalls: [{costUsd, model: 'm'}],
          route: 'default',
          verdict,
          wallSeconds,
        })
      );
    }

    expect(
      readRunEntries({effects, mainRoot: '/main'}).map((entry) => [
        entry.child_sessions,
        entry.cost_usd,
        entry.verdict,
      ])
    ).toEqual([
      [['session-0'], 4.5, 'parked'],
      [['session-1'], 1.25, 'interrupted'],
      [['session-2'], 6, 'clean'],
    ]);
    expect(runsLines({effects, mainRoot: '/main'}, 12)[0]).toBe(
      'Runs on this pull request, on this machine: 3 (2 not clean), $11.75, 31m05s'
    );
  });

  test('time a model call ran beside the CI wait is not waiting', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async ({preflight, state}) => {
      const {auditFolder} = preflight;

      await timeStage({auditFolder, effects, state}, 'Waiting for CI', () => {
        effects.advance(MINUTE);
        // It began half a minute before the wait did.
        appendEvent(effects, auditFolder, {
          kind: 'model-call',
          wallSeconds: 90,
        });
        effects.advance(MINUTE);
      });
    });

    expect(
      readRunEntries({effects, mainRoot: '/main'})[0]?.ci_wait_seconds
    ).toBe(60);
  });

  test('a run that publishes before a CI wait is logged records no wait', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      session.stage('Waiting for CI');

      throw new AuditStop('interrupted', 'the run was stopped');
    });

    expect(
      readRunEntries({effects, mainRoot: '/main'})[0]?.ci_wait_seconds
    ).toBeUndefined();
  });

  test('a run with no recorded end is not called interrupted', () => {
    const effects = fakeEffects({onRun: githubAt(HEAD)});

    recordRunStart(contextFor(effects), HEAD);

    expect(runsLines({effects, mainRoot: '/main'}, 12)[1]).toBe(
      'Run 1, no recorded end: the time is not known'
    );
  });

  test('a run says as it starts that there is no estimate yet', async () => {
    await runAudit(passingEffects(), OPTIONS, async () => {});

    expect(output.stderr).toContain(
      'gaia audit: Next default audit: no estimate yet (0 of the 5 past full runs it needs)\n'
    );
  });
});

test.each([
  ['no model', {}],
  [
    'a model with no tokens',
    {
      'claude-opus-5-5': {
        cache_read: 0,
        cache_write_1h: 0,
        cache_write_5m: 0,
        fresh_input: 0,
        output: 0,
      },
    },
  ],
])(
  'a run records that a call it stopped reported no usage: %s',
  (_title, usageByModel) => {
    const effects = fakeEffects({onRun: githubAt(HEAD)});
    const context = contextFor(effects);
    const call = {
      ...CALL,
      sessionId: '',
      unreportedSessionId: 'stopped',
      usageByModel,
    };

    publishVerdict(context, summary({calls: [call], verdict: 'interrupted'}));

    expect(readRunEntries(context)[0]).toMatchObject({
      child_sessions: ['stopped'],
      has_unreported_call: true,
    });
  }
);
