import {describe, expect, test} from 'vitest';
import type {ProcessResult} from '../../util/run-process.js';
import {
  BUILD_COST_END,
  BUILD_COST_START,
  replaceBuildCost,
  resetCostTotal,
  withBuildCost,
} from '../build-cost.js';
import {runAudit} from '../index.js';
import {publishVerdict} from '../publish.js';
import {recordDirectory} from '../record.js';
import type {RunEntry} from '../run-record.js';
import {readRunEntries} from '../run-record.js';
import type {RecordVerdict} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {argvOf, fail, fakeEffects, ok} from './fake-effects.js';
import {
  captureOutput,
  OPTIONS,
  passingEffects,
  RECORD,
} from './index-harness.js';
import {
  contextFor,
  FOLDER,
  githubAt,
  HEAD,
  isGh,
  summary,
} from './publish-world.js';

captureOutput();

const START = Date.parse('2026-12-06T00:00:00Z');

const at = (seconds: number): string =>
  new Date(START + seconds * 1000).toISOString();

const run = (
  startSecond: number,
  overrides: Partial<RunEntry> = {}
): RunEntry => ({
  audit: 'default',
  audit_folder: `/audit/${startSecond}`,
  child_sessions: [`child-${startSecond}`],
  cost_usd: 4.65,
  ended_at: at(startSecond + 1428),
  head: HEAD,
  pr: 12,
  requested_audit: 'default',
  route: 'default',
  schema: 1,
  started_at: at(startSecond),
  verdict: 'parked',
  wall_seconds: 1428,
  ...overrides,
});

type View = {
  active_seconds?: number;
  first_spend_at?: string;
  key: null | string;
  sum?: {total: number; unpriced: string[]; usd: null | number};
};

const VIEW = {
  active_seconds: 10_227,
  first_spend_at: at(0),
  key: 'branch:feat/x',
  sum: {total: 1_000_000, unpriced: [], usd: 62.69},
} satisfies View;

const viewOf = (overrides: Partial<View> = {}): ProcessResult =>
  ok(`${JSON.stringify({...VIEW, ...overrides})}\n`);

const EMPTY_VIEW = viewOf({sum: {total: 0, unpriced: [], usd: 0}});

const isUsage = (call: RunCall): boolean => argvOf(call)[2] === 'pr';

const isHeadBranchView = (call: RunCall): boolean =>
  call.args.includes('headRefName,isCrossRepository');

// A call that was killed, so it reported neither usage nor a cost.
const CALL = {
  cliCostUsd: 0,
  exitCode: 143,
  kind: 'review',
  label: 'Review',
  model: 'opus',
  sessionId: 'child-a',
  step: 'review-1',
  usageByModel: {},
  wallSeconds: 1,
};

const PUBLISHED_AT = 24_605;

// One publish of the cost block over these run entries and readouts.
const publishCost = (options: {
  body?: string;
  headBranch?: ProcessResult;
  headUsage?: ProcessResult;
  runs?: readonly RunEntry[];
  /** The publishing run's own calls. */
  sessionIds?: readonly string[];
  usage?: ProcessResult;
  verdict?: RecordVerdict;
}) => {
  const effects = fakeEffects({
    onRun: (call) => {
      if (isUsage(call)) {
        return argvOf(call).includes('--branch') ?
            options.headUsage
          : (options.usage ?? viewOf());
      }

      if (isHeadBranchView(call)) return options.headBranch ?? ok('\n');

      return isGh(call, 'pr', 'view') ?
          ok(options.body ?? 'Description.\n')
        : undefined;
    },
  });

  effects.now = () => new Date(at(PUBLISHED_AT));
  effects.files.set(
    `${recordDirectory('/main')}/runs.jsonl`,
    (options.runs ?? []).map((entry) => `${JSON.stringify(entry)}\n`).join('')
  );

  replaceBuildCost(contextFor(effects), {
    calls: (options.sessionIds ?? []).map((sessionId) => ({
      ...CALL,
      sessionId,
    })),
    verdict: options.verdict ?? 'clean',
  });

  return {
    body: effects.files.get(`${FOLDER}/pr-body.md`) ?? '',
    events: effects.files.get(`${FOLDER}/events.jsonl`) ?? '',
    excluded: effects.files.get(`${FOLDER}/child-sessions.txt`),
    runs: effects.runs,
  };
};

const TWO_RUNS = [
  run(20_000),
  run(23_000, {audit: 'specialist', cost_usd: 10.66, wall_seconds: 1606}),
];

const TABLE_HEAD = `| Step | Cost | Active | Wall clock |
|---|---:|---:|---:|`;

describe('the cost table', () => {
  test('a clean run replaces the earlier block with the build, each run and a total that adds up', () => {
    const {body, excluded, runs} = publishCost({
      body: `Before.\n\n${BUILD_COST_START}\n## Build cost\n\nAt least $2.00.\n${BUILD_COST_END}\n\nAfter.\n`,
      // Written out of order, with another pull request's run between.
      runs: [
        ...TWO_RUNS.toReversed(),
        run(21_000, {child_sessions: ['other'], pr: 13}),
      ],
    });

    expect(body).toBe(`Before.

${BUILD_COST_START}
## Cost

${TABLE_HEAD}
| Build | $62.69 | 2h50m27s | 5h59m31s |
| Audit | $4.65 | 23m48s | 23m48s |
| Specialist audit | $10.66 | 26m46s | 26m46s |
| **Total** | **$78.00** | **3h41m1s** | **6h50m5s** |
${BUILD_COST_END}

After.`);
    // Every run's own spend stays out of the build row, not only the last one's.
    expect(excluded?.split('\n').toSorted()).toEqual([
      '',
      'child-20000',
      'child-23000',
    ]);
    expect(argvOf(runs.find(isUsage) ?? {args: [], command: ''})).toEqual([
      'bash',
      '/machinery/.gaia/scripts/usage.sh',
      'pr',
      '12',
      '--exclude-sessions',
      `${FOLDER}/child-sessions.txt`,
      '--json',
    ]);
  });

  test('a parked run leaves the total open, and a run with no recorded end still has its row', () => {
    const {body} = publishCost({
      runs: [
        run(1000, {
          child_sessions: undefined,
          cost_usd: undefined,
          ended_at: undefined,
          verdict: 'interrupted',
          wall_seconds: undefined,
        }),
        run(20_000, {audit: 'loop'}),
      ],
      verdict: 'parked',
    });

    expect(body).toContain(`| Audit | not recorded | not known | not known |
| Full-loop audit | $4.65 | 23m48s | 23m48s |
| **Total** | - | - | - |`);
  });

  test.each<[string, ProcessResult, string]>([
    [
      'a model with no price',
      viewOf({sum: {total: 9, unpriced: ['claude-new'], usd: 0}}),
      '| Build | no price | 2h50m27s |',
    ],
    ['no spend', EMPTY_VIEW, '| Build | not recorded | not known |'],
    [
      'no linked branch',
      ok('{"pr":12,"key":null,"coverage":null}\n'),
      '| Build | not recorded | not known |',
    ],
    [
      'a view cut off at the deadline',
      {...viewOf(), exitCode: 124},
      '| Build | unavailable | not known |',
    ],
    [
      'inactive usage tracking',
      ok('usage tracking inactive: jq not found\n'),
      '| Build | unavailable | not known |',
    ],
  ])('names what it does not know: %s', (_title, usage, buildRow) => {
    const {body} = publishCost({runs: TWO_RUNS, usage});

    expect(body).toContain(buildRow);
    expect(body).toContain('| **Total** | **$15.31, without Build** |');
    expect(body).not.toContain('$0.00');
  });

  test('a readout with no first-spend time leaves only the wall clocks unknown', () => {
    const {body} = publishCost({
      runs: TWO_RUNS,
      usage: viewOf({first_spend_at: undefined}),
    });

    expect(body).toContain('| Build | $62.69 | 2h50m27s | not known |');
    expect(body).toContain(
      '| **Total** | **$78.00** | **3h41m1s** | **not known** |'
    );
  });

  test('an audit whose cost is partial shows no figure', () => {
    const {body} = publishCost({
      runs: [
        run(20_000, {has_unpriced: true}),
        run(23_000, {
          audit: 'specialist',
          has_unpriced: true,
          has_unreported_call: true,
        }),
      ],
    });

    expect(body).toContain('| Audit | no price |');
    expect(body).toContain('| Specialist audit | not recorded |');
    expect(body).toContain('**$62.69, without Audit and Specialist audit**');
  });
});

describe('the build readout', () => {
  test('leaves out the sessions of a run whose own history entry was not written', () => {
    expect(publishCost({sessionIds: ['own', '']}).excluded).toBe('own\n');
  });

  test('reads the head branch when the linked one has no spend', () => {
    const {body, runs} = publishCost({
      headBranch: ok('feat/head\n'),
      headUsage: viewOf(),
      usage: EMPTY_VIEW,
    });

    expect(argvOf(runs.findLast(isUsage) ?? {args: [], command: ''})).toContain(
      'feat/head'
    );
    expect(body).toContain('| Build | $62.69 |');
  });

  test.each<[string, ProcessResult, ProcessResult | undefined]>([
    ['a fork', ok('\n'), undefined],
    ['a failed head-branch lookup', fail('rate limited'), undefined],
    [
      'a head branch the readout refuses',
      ok('main\n'),
      {
        exitCode: 0,
        stderr: 'usage pr: --branch names no feature branch\n',
        stdout: '',
      },
    ],
  ])('stays not recorded for %s', (_title, headBranch, headUsage) => {
    const {body} = publishCost({headBranch, headUsage, usage: EMPTY_VIEW});

    expect(body).toContain('| Build | not recorded |');
  });

  test('keeps why a figure is low, or why there is none, in the run log', () => {
    const marked = publishCost({
      usage: {...viewOf(), stderr: '  ! unflushed: 1 file(s)\n'},
    });
    const refused = publishCost({
      usage: {
        exitCode: 0,
        stderr: `usage pr: unknown flag --json\n${'  ! a marker line\n'.repeat(200)}`,
        stdout: '',
      },
    });

    expect(marked.events).toContain('unflushed: 1 file(s)');
    expect(marked.body).not.toContain('unflushed');
    expect(refused.events).toContain('"error":"usage pr: unknown flag --json"');
    expect(publishCost({usage: ok('PR #7 Cost\n')}).events).toContain(
      'something other than its JSON view'
    );
  });

  test('runs without the starting session id, so it never flushes a live session as finished', () => {
    const previous = process.env.CLAUDE_CODE_SESSION_ID;

    process.env.CLAUDE_CODE_SESSION_ID = 'main-session';

    try {
      const usage = publishCost({}).runs.find(isUsage);

      expect(usage?.options?.env).toBeDefined();
      expect(usage?.options?.env?.CLAUDE_CODE_SESSION_ID).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CODE_SESSION_ID;
      else process.env.CLAUDE_CODE_SESSION_ID = previous;
    }
  });

  test('runs under a deadline, as every GitHub call beside it does', () => {
    const {runs} = publishCost({usage: EMPTY_VIEW});

    expect(
      runs
        .filter((call) => call.args[2] === 'bounded-run')
        .map((call) => argvOf(call).slice(0, 3))
    ).toEqual([
      ['bash', '/machinery/.gaia/scripts/usage.sh', 'pr'],
      ['gh', 'pr', 'view'],
      ['gh', 'pr', 'view'],
      ['gh', 'pr', 'edit'],
    ]);
    expect(runs.filter((call) => call.command === 'gh')).toEqual([]);
  });
});

const tableWith = (total: string): string =>
  withBuildCost(
    'Description.',
    `${BUILD_COST_START}\n## Cost\n\n${TABLE_HEAD}\n| Build | $1.00 | 1m0s | 1m0s |\n${total}\n${BUILD_COST_END}`
  );

const startRun = async (
  body: ProcessResult
): Promise<{bodyAtStart?: string; effects: FakeEffects}> => {
  const effects = passingEffects((call) =>
    isGh(call, 'pr', 'view', '12', '--json', 'body') ? body : undefined
  );
  let bodyAtStart: string | undefined;

  await runAudit(effects, OPTIONS, async () => {
    const edit = effects.runs.find((call) => isGh(call, 'pr', 'edit'));

    bodyAtStart = effects.files.get(edit?.args.at(-1) ?? '');
  });

  return {bodyAtStart, effects};
};

describe('another run starting', () => {
  const SHOWN = tableWith('| **Total** | **$1.00** | **1m0s** | **1m0s** |');
  const OPEN = tableWith('| **Total** | - | - | - |');

  test('takes the total out before its flow, and leaves the rest of the body', async () => {
    const {bodyAtStart} = await startRun(ok(SHOWN));

    expect(bodyAtStart).toBe(OPEN.trimEnd());
  });

  test('goes on when the total cannot be taken out', async () => {
    const {bodyAtStart, effects} = await startRun(fail('HTTP 502'));
    const folder = [...effects.files].find(([, text]) =>
      text.includes('cost-total-reset-failed')
    );

    expect(bodyAtStart).toBeUndefined();
    expect(folder?.[1]).toContain('HTTP 502');
    expect(effects.files.get(RECORD)).toBeDefined();
  });

  test.each([
    ['no total shown', OPEN],
    ['no block', 'Prose.\n| **Total** | 3 |\n'],
  ])('writes nothing with %s', (_title, body) => {
    const effects = fakeEffects({onRun: () => ok(body)});

    const context = contextFor(effects);

    resetCostTotal(effects, context, context);

    expect(effects.runs.filter((call) => isGh(call, 'pr', 'edit'))).toEqual([]);
  });
});

test('a run records that a call it stopped reported no usage', () => {
  const effects = fakeEffects({onRun: githubAt(HEAD)});
  const context = contextFor(effects);
  publishVerdict(context, summary({calls: [CALL], verdict: 'interrupted'}));

  expect(readRunEntries(context)[0]?.has_unreported_call).toBe(true);
});
