import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {auditInRoot} from '../audit-in-root.js';
import {AuditStop} from '../model.js';
import type {AuditFlow} from '../session.js';
import type {FlowContext, Leftover} from '../state.js';
import type {NarrowPlan} from '../tier.js';
import {carryLeftovers} from '../worthiness-recorded.js';
import {runWorthiness} from '../worthiness.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import type {FakeEffects} from './fake-effects.js';
import {BASE, github, OTHER_HEAD, RECORDS} from './park-accept-world.js';
import {FOLDER, HEAD} from './publish-world.js';

const RUN_FOLDER = '/main/.gaia/local/runs/feat/x';
const RECORDED = `${RUN_FOLDER}/recorded-residuals.jsonl`;

type CodeTest = {
  file: string;
  fullName: string;
  line: number;
  signal: string;
};

const codeTest = (fields: Partial<CodeTest> = {}): CodeTest => ({
  file: 'a.test.ts',
  fullName: 'does a thing',
  line: 5,
  signal: 's1',
  ...fields,
});

type World = {
  /** What the working tree holds; undefined when its signals cannot be read. */
  code: CodeTest[] | undefined;
  effects: FakeEffects;
  isPruneFailing: boolean;
  /** What the route step answers, per call. */
  routes: object[][];
};

const recordedLine = (entry: CodeTest, reason: string): string =>
  JSON.stringify({
    file: entry.file,
    finding_class: 'holistic/unclassified',
    fullName: entry.fullName,
    line: entry.line,
    member: 'worthiness-evaluator',
    path: entry.file,
    reason,
    signal: entry.signal,
    source: 'worthiness',
  });

const isSameTest = (one: CodeTest, other: CodeTest): boolean =>
  one.file === other.file &&
  one.fullName === other.fullName &&
  one.signal === other.signal;

// The step script's own prune and settle are covered by worthiness-step.bats;
// this answers as they do.
const world = (): World => {
  const state: World = {
    code: [codeTest()],
    effects: fakeEffects({
      onRun: (call) => {
        const script = call.args[0] ?? '';

        if (call.command === 'ls' && call.args.at(-1) === RECORDS) {
          return ok(
            [...state.effects.files.keys()]
              .filter((file) => file.startsWith(`${RECORDS}/`))
              .map((file) => file.slice(RECORDS.length + 1))
              .join('\n')
          );
        }

        if (call.args.join(' ').includes('print_child_settings')) {
          return ok('{"permissions":{}}\n');
        }

        if (!script.endsWith('worthiness-step.sh')) {
          return call.command === 'git' && call.args.at(-1) === 'HEAD' ?
              ok(`${HEAD}\n`)
            : github(call);
        }

        const option = (name: string): string =>
          call.args[call.args.indexOf(name) + 1] ?? '';
        const text = state.effects.files.get(RECORDED);

        if (call.args[1] === 'route') {
          return ok(JSON.stringify(state.routes.shift() ?? []));
        }

        if (call.args[1] === 'settle') {
          state.effects.files.set(
            RECORDED,
            `${text ?? ''}${recordedLine(
              {
                file: option('--file'),
                fullName: option('--full-name'),
                line: Number(option('--first-line')),
                signal: option('--signal'),
              },
              option('--reason')
            )}\n`
          );
        }

        if (call.args[1] !== 'prune') return ok();

        if (state.isPruneFailing) return fail('cannot prune', 3);

        const {code, effects} = state;

        if (text === undefined || code === undefined) return ok();

        const kept = text
          .split('\n')
          .filter((line) => line !== '')
          .flatMap((line) => {
            if (!line.startsWith('{"file"')) return [line];

            const row = JSON.parse(line) as CodeTest;
            const current = code.find((entry) => isSameTest(entry, row));

            return current === undefined ?
                []
              : [JSON.stringify({...row, line: current.line})];
          });

        effects.files.set(RECORDED, kept.map((line) => `${line}\n`).join(''));

        return ok();
      },
    }),
    isPruneFailing: false,
    routes: [],
  };

  return state;
};

const route = (entry: CodeTest, routed: string, artifact: string): object => ({
  artifact,
  file: entry.file,
  firstLine: entry.line,
  fullName: entry.fullName,
  route: routed,
  signal: entry.signal,
});

/** One audit run of `flow`, returning the test rows its record lists. */
const audit = async (
  {effects}: World,
  flow: AuditFlow
): Promise<Leftover[]> => {
  await auditInRoot(effects, {
    flow,
    options: {
      driver: '/main/.gaia/cli/gaia',
      isKeepTemp: false,
      isLoop: false,
      isProgress: false,
      isSpecialist: false,
      mainDriver: '/main/.gaia/cli/gaia',
      mainRoot: '/main',
      pr: 12,
      root: '/tree',
    },
    preflight: {
      auditFolder: FOLDER,
      base: BASE,
      machineryRoot: '/machinery',
      preAuditHead: HEAD,
      runFolder: RUN_FOLDER,
    } as Parameters<typeof auditInRoot>[1]['preflight'],
    temporaryRoot: '/audit-temp-root',
  });

  const record = JSON.parse(
    effects.files.get(`${RECORDS}/record-${HEAD}.json`) ?? '{}'
  ) as {leftovers?: Leftover[]};

  // The next run reads this one's record from the head it moved off.
  effects.files.delete(`${RECORDS}/record-${HEAD}.json`);
  effects.files.set(
    `${RECORDS}/record-${OTHER_HEAD}.json`,
    JSON.stringify({...record, head: OTHER_HEAD})
  );
  effects.advance(1000);

  return record.leftovers ?? [];
};

const worthinessPass: AuditFlow = async (session) =>
  runWorthiness({
    ...session.preflight,
    ...session.options,
    call: session.call,
    effects: session.effects,
    state: session.state,
  } as unknown as FlowContext);

const parkEarly: AuditFlow = async () => {
  throw new AuditStop('parked', 'a confirmed Major was left open');
};

const placed = (rows: readonly Leftover[]): string[] =>
  rows.map(
    ({class: rowClass, line, path, summary}) =>
      `${rowClass} ${path}:${line} ${summary}`
  );

const FIRST_ROW = 'worthiness/fix a.test.ts:5 does a thing: asserts nothing';

// The plan of a delta run that starts from the first run's record.
const deltaFromFirst: NarrowPlan = {
  ancestor: OTHER_HEAD,
  isSpecialistSeed: false,
  leftovers: [
    {
      class: 'worthiness/fix',
      line: 5,
      path: 'a.test.ts',
      summary: 'does a thing: asserts nothing',
    },
  ],
  paths: ['a.test.ts'],
  priorFindings: [],
  reason: 'changes since ccccccccc',
  tier: 'delta',
};

/** A first run that records `does a thing` as a fix. */
const recordedOnce = async (): Promise<World> => {
  const state = world();

  state.routes = [[route(codeTest(), 'fix', 'asserts nothing')]];
  expect(placed(await audit(state, worthinessPass))).toEqual([FIRST_ROW]);

  return state;
};

beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a recorded test keeps its row on the next run', () => {
  test.each<[string, (state: World) => void, AuditFlow]>([
    ['a worthiness pass that calls it settled', () => {}, worthinessPass],
    ['a park before the worthiness pass', () => {}, parkEarly],
    [
      'a failed prune',
      (state) => {
        state.isPruneFailing = true;
      },
      worthinessPass,
    ],
    [
      'a missing recorded file',
      ({effects}) => {
        effects.files.delete(RECORDED);
      },
      worthinessPass,
    ],
    [
      'an empty recorded file',
      ({effects}) => {
        effects.files.set(RECORDED, '');
      },
      worthinessPass,
    ],
    [
      'signals that cannot be read',
      (state) => {
        state.code = undefined;
      },
      worthinessPass,
    ],
  ])('with %s', async (_case, change, flow) => {
    const state = await recordedOnce();

    change(state);

    expect(placed(await audit(state, flow))).toEqual([FIRST_ROW]);
    // And on the one after, which reads the second run's record.
    expect(placed(await audit(state, flow))).toEqual([FIRST_ROW]);
  });

  test('after an interrupted run between them', async () => {
    const state = await recordedOnce();

    state.effects.files.delete(RECORDED);
    await audit(state, async () => {
      throw new AuditStop('interrupted', 'rate limit');
    });

    expect(placed(await audit(state, worthinessPass))).toEqual([FIRST_ROW]);
  });

  test('at the line its test moved to', async () => {
    const state = await recordedOnce();

    state.code = [codeTest({line: 9})];

    expect(placed(await audit(state, worthinessPass))).toEqual([
      'worthiness/fix a.test.ts:9 does a thing: asserts nothing',
    ]);
  });
});

describe('a recorded test loses its row', () => {
  test.each<[string, CodeTest[]]>([
    ['deleted', []],
    ['rewritten', [codeTest({signal: 's2'})]],
  ])('once it is %s, between runs or by this one', async (_case, code) => {
    const between = await recordedOnce();

    between.code = code;
    expect(await audit(between, parkEarly)).toEqual([]);

    // A fix after the worthiness pass, such as the CI one.
    const during = await recordedOnce();

    expect(
      await audit(during, async (session) => {
        await worthinessPass(session);
        during.code = code;
      })
    ).toEqual([]);
  });

  test('to the reason a later deferral gives its rewritten test', async () => {
    const state = await recordedOnce();
    const rewritten = codeTest({signal: 's2'});

    state.code = [rewritten];
    state.effects.files.set(
      RECORDED,
      `${recordedLine(rewritten, 'criterion 2: late')}\n`
    );

    const rows = await audit(state, async (session) => {
      session.state.tier = deltaFromFirst;
      await worthinessPass(session);
    });

    expect(placed(rows)).toEqual([
      'worthiness/residual a.test.ts:5 does a thing: criterion 2: late',
    ]);
  });

  test('to the new verdict once it is rewritten and judged again, though the prune fails', async () => {
    for (const isPruneFailing of [false, true]) {
      const state = await recordedOnce();
      const rewritten = codeTest({signal: 's2'});

      state.code = [rewritten];
      state.isPruneFailing = isPruneFailing;
      state.routes = [[route(rewritten, 'delete', 'redundant')]];

      const rows = await audit(state, async (session) => {
        session.state.tier = deltaFromFirst;
        await worthinessPass(session);
      });

      expect(placed(rows)).toEqual([
        'worthiness/delete a.test.ts:5 does a thing: redundant',
      ]);
    }
  });
});

describe('rows tell tests apart', () => {
  test('by name when a line shift puts one at the other’s old line', async () => {
    const state = await recordedOnce();
    const inserted = codeTest({fullName: 'another', signal: 's9'});

    state.code = [inserted, codeTest({line: 9})];
    state.isPruneFailing = true;
    state.effects.files.set(
      RECORDED,
      `${state.effects.files.get(RECORDED) ?? ''}${recordedLine(inserted, 'criterion 2: late')}\n`
    );

    expect(placed(await audit(state, worthinessPass))).toEqual([
      FIRST_ROW,
      'worthiness/residual a.test.ts:5 another: criterion 2: late',
    ]);
  });

  test('by signal when two in one file share a name', async () => {
    const state = world();
    const twins = [codeTest(), codeTest({line: 9, signal: 's2'})];

    state.code = twins;
    state.routes = [twins.map((twin) => route(twin, 'fix', twin.signal))];

    const rows = [
      'worthiness/fix a.test.ts:5 does a thing: s1',
      'worthiness/fix a.test.ts:9 does a thing: s2',
    ];

    expect(placed(await audit(state, worthinessPass))).toEqual(rows);
    expect(placed(await audit(state, parkEarly))).toEqual(rows);
  });
});

test('a row recorded in another run folder is not listed', async () => {
  const state = world();

  state.effects.files.set(
    '/main/.gaia/local/runs/feat/y/recorded-residuals.jsonl',
    `${recordedLine(codeTest(), 'criterion 2: elsewhere')}\n`
  );

  expect(await audit(state, worthinessPass)).toEqual([]);
});

test('a test deferred after the last run gets its row, whatever the next run reaches', async () => {
  for (const flow of [worthinessPass, parkEarly]) {
    const state = world();

    state.effects.files.set(
      RECORDED,
      `${recordedLine(codeTest(), 'criterion 2: late')}\nnot json\n{"source":"review"}\n`
    );

    expect(placed(await audit(state, flow))).toEqual([
      'worthiness/residual a.test.ts:5 does a thing: criterion 2: late',
    ]);
  }
});

describe('a row an older record lists without naming its test', () => {
  const unnamed = {
    class: 'worthiness/delete',
    line: 4,
    path: 'a.test.ts',
    summary: 'does a thing: redundant',
  };

  const olderRecord = async (): Promise<World> => {
    const state = world();

    await audit(state, async (session) => {
      session.state.leftovers.push(unnamed);
    });

    return state;
  };

  test('stays when nothing recorded matches it', async () => {
    const state = await olderRecord();

    expect(await audit(state, worthinessPass)).toEqual([unnamed]);
  });

  test('gives its class to the recorded row for its test, listed once', async () => {
    const state = await olderRecord();

    state.effects.files.set(
      RECORDED,
      `${recordedLine(codeTest(), 'redundant')}\n`
    );

    expect(placed(await audit(state, worthinessPass))).toEqual([
      'worthiness/delete a.test.ts:5 does a thing: redundant',
    ]);
  });
});

test('a run that continues from a record lists each test once, beside that record’s other leftovers', async () => {
  const state = await recordedOnce();
  const unchecked = {
    class: 'audit-prose-unchecked',
    line: 0,
    path: '-',
    summary: 'the prose check timed out',
  };

  const rows = await audit(state, async (session) => {
    carryLeftovers(session.state, [
      ...(deltaFromFirst.leftovers ?? []),
      unchecked,
    ]);
  });

  expect(placed(rows)).toEqual([
    FIRST_ROW,
    'audit-prose-unchecked -:0 the prose check timed out',
  ]);
});
