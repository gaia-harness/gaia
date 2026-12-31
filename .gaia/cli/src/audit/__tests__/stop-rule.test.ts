// gaia-line-limit: exempt until this file is split
import {describe, expect, test, vi} from 'vitest';
import path from 'node:path';
import {auditFlow} from '../audit-flow.js';
import {AuditStop, explainedPark} from '../audit-stop.js';
import {MAXIMUM_CI_FIXES} from '../ci-verdict.js';
import {parkOnSpentReviews} from '../default-flow-ci.js';
import {parkOnDiscardedTest} from '../discarded-test.js';
import {checkingWording} from '../false-wording.js';
import type {AuditFlow} from '../index.js';
import {runAudit} from '../index.js';
import {judgeStanding} from '../judge-standing.js';
import {recordDirectory} from '../record.js';
import type {RunEntry} from '../run-record.js';
import {readRunEntries} from '../run-record.js';
import type {Finding} from '../state.js';
import {PR_BODY_FILE} from '../state.js';
import {stopReason} from '../stop-rule.js';
import {finding} from './comment-fixtures.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {ok} from './fake-effects.js';
import {
  captureOutput,
  HEAD,
  isCheckRunsRead,
  OPTIONS,
  output,
  passingEffects,
  throwing,
} from './index-harness.js';

captureOutput();

const MINUTE = 60_000;

type Row = Pick<RunEntry, 'after_stop' | 'stopped_on_findings' | 'verdict'>;

const PARK: Row = {stopped_on_findings: true, verdict: 'parked'};

const OTHER_PARK: Row = {verdict: 'parked'};

const CLEAN: Row = {verdict: 'clean'};

describe('stopReason', () => {
  test.each<[string, Row[], boolean]>([
    ['two parks on findings', [PARK, PARK], false],
    ['three parks on findings', [PARK, PARK, PARK], true],
    ['a clean verdict between them', [PARK, PARK, CLEAN, PARK], false],
    [
      'runs between them that ended another way',
      [PARK, OTHER_PARK, PARK, {verdict: 'interrupted'}, PARK],
      true,
    ],
    ['parks on something else', [OTHER_PARK, OTHER_PARK, OTHER_PARK], false],
    [
      'a run a person started after the stop, the first of a new three',
      [PARK, PARK, PARK, {...PARK, after_stop: true}, PARK],
      false,
    ],
    [
      'three parks from the run a person started',
      [PARK, PARK, PARK, {...PARK, after_stop: true}, PARK, PARK],
      true,
    ],
  ])('%s', (_title, runs, isStopped) => {
    expect(stopReason(runs) !== undefined).toBe(isStopped);
  });
});

const MAJOR = finding({id: 'review#1', outcome: 'open', severity: 'Major'});

const parking =
  (error: () => AuditStop): AuditFlow =>
  async ({state}) => {
    state.findings.push(
      {...MAJOR},
      finding({id: 'review#2', outcome: 'fixed'}),
      finding({id: 'review#3', outcome: 'refuted'})
    );

    throw error();
  };

const onFindings = parking(
  () => new AuditStop('parked', 'a confirmed Major was left open', [MAJOR])
);

const runOnce = async (
  effects: FakeEffects,
  flow: AuditFlow,
  isAfterStop = false
): Promise<number> => {
  output.stderr = '';
  output.stdout = '';
  const exitCode = await runAudit(effects, {...OPTIONS, isAfterStop}, flow);

  effects.advance(MINUTE);

  return exitCode;
};

const parkThreeTimes = async (effects: FakeEffects): Promise<void> => {
  await runOnce(effects, onFindings);
  await runOnce(effects, onFindings);
  await runOnce(effects, onFindings);
};

const entriesOf = (effects: FakeEffects): RunEntry[] =>
  readRunEntries({effects, mainRoot: '/main'});

const withMergeBase = (call: RunCall): ReturnType<typeof ok> | undefined =>
  call.command === 'git' && call.args.includes('merge-base') ?
    ok(`${'b'.repeat(40)}\n`)
  : undefined;

/** A person accepts every finding of the last park, which `park` describes. */
const acceptLastPark = (effects: FakeEffects, park: object): void => {
  const folder = recordDirectory('/main');
  const stoppingFile = path.join(folder, 'stopping-12.json');
  const stopping = JSON.parse(effects.files.get(stoppingFile) ?? '{}') as {
    findings: object[];
  };

  effects.files.set(stoppingFile, JSON.stringify({...stopping, ...park}));
  effects.files.set(
    path.join(folder, `accept-${HEAD}.json`),
    JSON.stringify({
      accepted: stopping.findings.map((accepted) => ({
        at: '2026-12-08T00:00:00Z',
        finding: accepted,
        reason: 'by design',
      })),
      head: HEAD,
      pr: 12,
      schema: 1,
    })
  );
};

const RED_CHECK = finding({
  id: 'ci#1',
  outcome: 'open',
  severity: 'Critical',
  source: 'ci',
});

/** The parts of a flow's context that these parks read. */
const contextOf = (
  session: Parameters<AuditFlow>[0]
): Parameters<typeof parkOnDiscardedTest>[0] =>
  ({
    auditFolder: session.preflight.auditFolder,
    effects: session.effects,
    state: session.state,
  }) as unknown as Parameters<typeof parkOnDiscardedTest>[0];

/** The judge redirects `target` when the run has no CI fix left. */
const judgedWithNoFixLeft =
  (target: typeof RED_CHECK): AuditFlow =>
  async (session) => {
    session.state.findings.push({...target});

    await judgeStanding(
      {
        ciFixes: {isRedPushed: true, spent: MAXIMUM_CI_FIXES},
        context: contextOf(session),
        heldOut: [],
        steps: {
          judgeFinding: async () => ({
            decision: 'redirect',
            direction: 'fix it there',
            reasoning: 'the fix missed it',
          }),
          recordPreexisting: async (
            _context: unknown,
            findings: readonly unknown[]
          ) => findings,
        },
      } as unknown as Parameters<typeof judgeStanding>[0],
      'the fix cap is reached'
    );
  };

describe('a park on findings to fix counts when the findings it lists do not show it', () => {
  test.each<[string, AuditFlow]>([
    [
      'a discarded security test',
      async (session) => {
        session.state.findings.push(
          finding({discardedTestTargets: ['review#9'], outcome: 'recorded'})
        );
        parkOnDiscardedTest(contextOf(session));
      },
    ],
    ['the judge asks for a fix of a red check', judgedWithNoFixLeft(RED_CHECK)],
    [
      'the same judge park, inside a wording check of the whole branch',
      async (session) => {
        session.state.tier = {
          isWholeBranch: true,
          tier: 'prose',
        } as NonNullable<typeof session.state.tier>;
        await checkingWording(contextOf(session), async () => {
          await judgedWithNoFixLeft(RED_CHECK)(session);
        });
      },
    ],
    [
      'a discarded security test, parked on beside a red check',
      async (session) => {
        session.state.findings.push(
          finding({discardedTestTargets: ['review#9'], outcome: 'recorded'})
        );
        parkOnSpentReviews(contextOf(session), [RED_CHECK], false);
      },
    ],
  ])('%s', async (_title, flow) => {
    const effects = passingEffects();

    await runOnce(effects, flow);

    expect(entriesOf(effects)[0]?.stopped_on_findings).toBe(true);
  });
});

describe('a pull request whose runs keep parking on findings', () => {
  test('is told at the third park, and its fourth run does not start', async () => {
    let checkReads = 0;
    const effects = passingEffects((call) => {
      if (isCheckRunsRead(call)) checkReads += 1;

      return undefined;
    });

    await runOnce(effects, onFindings);
    await runOnce(effects, onFindings);

    expect(output.stdout).not.toContain("a person's word");

    await runOnce(effects, onFindings);

    expect(output.stdout).toContain(
      "3 audit runs in a row parked on findings to fix, so the next one needs a person's word"
    );

    const flow = vi.fn(async () => {});
    const readsBefore = checkReads;

    await expect(runOnce(effects, flow)).resolves.toBe(5);
    expect(flow).not.toHaveBeenCalled();
    expect(checkReads).toBe(readsBefore);
    expect(entriesOf(effects)).toHaveLength(3);
    expect(output.stderr).toContain('gaia audit: stopped: ');
    expect(output.stderr).toContain('--after-stop');
    expect(output.stderr).toContain(
      '| 3 | parked on findings | 3 | 1 | 1 | $0.00 | 0m00s | 0m00s |'
    );
  });

  test('goes on when a person says so, and the count starts again from that run', async () => {
    const effects = passingEffects();

    await parkThreeTimes(effects);

    await expect(runOnce(effects, onFindings, true)).resolves.toBe(3);
    expect(entriesOf(effects).at(-1)?.after_stop).toBe(true);
    await expect(runOnce(effects, onFindings)).resolves.toBe(3);
    await expect(runOnce(effects, onFindings)).resolves.toBe(3);
    await expect(runOnce(effects, onFindings)).resolves.toBe(5);
  });

  test('the flag before any stop does not start the count again', async () => {
    const effects = passingEffects();

    await runOnce(effects, onFindings);
    await runOnce(effects, onFindings);
    await runOnce(effects, onFindings, true);

    await expect(runOnce(effects, onFindings)).resolves.toBe(5);
  });

  test.each([true, false])(
    'is not refused a rerun on a person’s accepts (every stage of the park ran: %s)',
    async (isEveryStageRun) => {
      const base = 'b'.repeat(40);
      const effects = passingEffects((call) =>
        call.command === 'git' && call.args.includes('merge-base') ?
          ok(`${base}\n`)
        : undefined
      );

      await parkThreeTimes(effects);

      const folder = recordDirectory('/main');
      const stoppingFile = path.join(folder, 'stopping-12.json');
      const stopping = JSON.parse(effects.files.get(stoppingFile) ?? '{}') as {
        findings: object[];
      };

      effects.files.set(
        stoppingFile,
        JSON.stringify({...stopping, isEveryStageRun})
      );
      effects.files.set(
        path.join(folder, `accept-${HEAD}.json`),
        JSON.stringify({
          accepted: stopping.findings.map((accepted) => ({
            at: '2026-12-08T00:00:00Z',
            finding: accepted,
            reason: 'by design',
          })),
          head: HEAD,
          pr: 12,
          schema: 1,
        })
      );

      await expect(runOnce(effects, async () => {})).resolves.toBe(0);
    }
  );

  test('is not refused a rerun on accepts of a requirement conflict', async () => {
    const effects = passingEffects(withMergeBase);

    await parkThreeTimes(effects);
    acceptLastPark(effects, {isConflictPark: true});

    await expect(runOnce(effects, async () => {})).resolves.toBe(0);
  });

  test('the flag on a run a person’s accepts also cover starts a new count', async () => {
    const effects = passingEffects(withMergeBase);

    await parkThreeTimes(effects);
    acceptLastPark(effects, {isEveryStageRun: false});
    await runOnce(effects, onFindings, true);

    expect(entriesOf(effects).at(-1)?.after_stop).toBe(true);
  });
});

describe('the counts a run records for the runs table', () => {
  test('counts a disputed finding the run stopped on as left', async () => {
    const effects = passingEffects();
    const disputed = {...MAJOR, outcome: 'disputed' as const};

    await runOnce(effects, async ({state}) => {
      state.findings.push({...disputed});

      throw new AuditStop('parked', 'a false sentence was left', [disputed]);
    });

    expect(entriesOf(effects)[0]?.findings).toStrictEqual({
      fixed: 0,
      left: 1,
      raised: 1,
    });
  });

  test.each<[string, Partial<Finding>]>([
    ['a recorded Minor', {outcome: 'recorded'}],
    [
      'a deferred Minor',
      {
        deferral: {by: 'judge', criterion: 2, reason: 'a person decides'},
        outcome: 'deferred',
      },
    ],
    [
      'a finding on the description',
      {file: PR_BODY_FILE, line: undefined, outcome: 'recorded'},
    ],
  ])(
    'does not count %s of the parked run as raised by the rerun on its accepts',
    async (_title, fields) => {
      const effects = passingEffects(withMergeBase);
      const minor = finding({
        id: 'review#4',
        severity: 'Minor',
        summary: 'a helper has a vague name',
        ...fields,
      });

      await runOnce(effects, async (session) => {
        session.state.findings.push({...minor});
        await onFindings(session);
      });
      acceptLastPark(effects, {isEveryStageRun: true});

      await expect(runOnce(effects, auditFlow)).resolves.toBe(0);
      expect(entriesOf(effects).at(-1)?.findings).toStrictEqual({
        fixed: 0,
        left: 1,
        raised: 0,
      });
    }
  );
});

describe('a park that is not on findings to fix does not count', () => {
  test.each<[string, AuditFlow]>([
    ['CI', throwing(new AuditStop('parked', 'CI red: test'))],
    ['a driver error', throwing(new Error('boom'))],
    [
      'a red check listed as its only finding',
      throwing(new AuditStop('parked', 'CI red: test', [RED_CHECK])),
    ],
    [
      'a failed gate listed as its only finding',
      throwing(
        new AuditStop('parked', 'the gate failed', [
          {...RED_CHECK, id: 'final-gate#1', source: 'final-gate'},
        ])
      ),
    ],
    [
      'a requirement conflict',
      async (session) => {
        session.state.isConflictPark = true;
        await onFindings(session);
      },
    ],
    [
      "a judge's question",
      async (session) => {
        session.state.isQuestionPark = true;
        await parking(() => explainedPark('the judge parked it', [MAJOR]))(
          session
        );
      },
    ],
  ])('%s', async (_title, flow) => {
    const effects = passingEffects();

    await runOnce(effects, flow);

    expect(entriesOf(effects)[0]).toMatchObject({verdict: 'parked'});
    expect(entriesOf(effects)[0]?.stopped_on_findings).toBeUndefined();
  });

  test('a head that moved during the run', async () => {
    let head = HEAD;
    const effects = passingEffects((call) =>
      (
        call.command === 'git' &&
        call.args.includes('rev-parse') &&
        call.args.at(-1) === 'HEAD'
      ) ?
        ok(`${head}\n`)
      : undefined
    );

    await runOnce(effects, async (session) => {
      head = 'd'.repeat(40);
      await onFindings(session);
    });

    expect(entriesOf(effects)[0]).toMatchObject({verdict: 'parked'});
    expect(entriesOf(effects)[0]?.stopped_on_findings).toBeUndefined();
  });
});
