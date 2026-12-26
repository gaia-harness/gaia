import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import type {AuditFlow} from '../session.js';
import {newestRecord} from '../tier.js';
import {carryLeftovers} from '../worthiness-recorded.js';
import type {FakeEffects} from './fake-effects.js';
import {OTHER_HEAD, RECORDS} from './park-accept-world.js';
import {
  audit,
  codeTest,
  deltaFromFirst,
  FIRST_ROW,
  parkEarly,
  placed,
  RECORDED,
  recordedLine,
  recordedOnce,
  route,
  world,
  worthinessPass,
} from './test-rows-world.js';
import type {CodeTest, World} from './test-rows-world.js';

beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const MOVED_HEAD = 'f'.repeat(40);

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
      'a prune step that predates its report line',
      (state) => {
        state.isPruneOld = true;
      },
      worthinessPass,
    ],
    [
      'a setup step that throws before the flow',
      ({effects}) => {
        effects.files.set('/machinery/.claude/settings.json', 'not json');
        effects.files.delete(RECORDED);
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

test('a recorded test keeps its row when only an uncommitted edit deleted it', async () => {
  const state = await recordedOnce();

  const rows = await audit(state, async (session) => {
    await worthinessPass(session);
    state.code = [];
    state.isTreeDirty = true;

    throw new AuditStop('parked', 'the worthiness evaluator changed the tree');
  });

  expect(placed(rows)).toEqual([FIRST_ROW]);
});

test.each<[string, (state: World) => AuditFlow]>([
  [
    'before its test review',
    (state) => async (session) => {
      state.headNow = MOVED_HEAD;
      await worthinessPass(session);
    },
  ],
  [
    'after it',
    (state) => async (session) => {
      await worthinessPass(session);
      state.headNow = MOVED_HEAD;
    },
  ],
])(
  'a recorded test keeps its row when HEAD moved %s to a commit without it',
  async (_, flow) => {
    const state = await recordedOnce();

    state.code = [];

    expect(placed(await audit(state, flow(state)))).toEqual([FIRST_ROW]);
    expect(state.effects.files.get(RECORDED)).toContain('does a thing');
  }
);

test('a run whose recorded file cannot be written still publishes, its rows listed', async () => {
  const state = await recordedOnce();
  const {effects} = state;
  const {files, writeFile} = effects;

  files.delete(RECORDED);

  const refuse = (file: string): void => {
    if (file === RECORDED) throw new Error('ENOSPC');
  };

  effects.appendFile = refuse;

  effects.writeFile = (file, ...rest) => {
    refuse(file);
    writeFile(file, ...rest);
  };

  expect(placed(await audit(state, parkEarly))).toEqual([FIRST_ROW]);
});

test.each([
  ['before the prune', 1],
  ['after it', 3],
])(
  'a recorded file that cannot be read %s loses no row',
  async (_case, failingRead) => {
    const state = await recordedOnce();
    const {effects} = state;
    const {files, readFile} = effects;
    const late = codeTest({fullName: 'late', line: 9, signal: 's9'});

    state.code = [codeTest(), late];
    files.set(RECORDED, `${recordedLine(late, 'criterion 2: late')}\n`);

    const rows = await audit(state, async () => {
      let reads = 0;

      effects.readFile = (file) => {
        if (file === RECORDED) reads += 1;

        return file === RECORDED && reads === failingRead ?
            undefined
          : readFile(file);
      };
    });

    effects.readFile = readFile;

    expect(placed(rows)).toContain(FIRST_ROW);
    expect(files.get(RECORDED)).toContain('criterion 2: late');
  }
);

const deltaPass: AuditFlow = async (session) => {
  session.state.tier = deltaFromFirst;
  await worthinessPass(session);
};

describe('a recorded test loses its row', () => {
  test.each<[string, (effects: FakeEffects) => void]>([
    ['still recorded', () => {}],
    [
      'recorded only in the newest record',
      ({files}) => {
        files.delete(RECORDED);
      },
    ],
  ])(
    'once the unchanged test is judged worth keeping, %s',
    async (_case, change) => {
      const state = await recordedOnce();

      change(state.effects);
      state.routes = [[route(codeTest(), 'keep', '')]];

      expect(await audit(state, worthinessPass)).toEqual([]);
      expect(await audit(state, parkEarly)).toEqual([]);
    }
  );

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

    const rows = await audit(state, deltaPass);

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

      const rows = await audit(state, deltaPass);

      expect(placed(rows)).toEqual([
        'worthiness/delete a.test.ts:5 does a thing: redundant',
      ]);
    }
  });

  test('to the new verdict when the prune cannot read a rewritten test’s file', async () => {
    const state = await recordedOnce();
    const rewritten = codeTest({signal: 's2'});

    state.code = undefined;
    state.routes = [[route(rewritten, 'delete', 'redundant')]];

    const rows = ['worthiness/delete a.test.ts:5 does a thing: redundant'];

    expect(placed(await audit(state, deltaPass))).toEqual(rows);
    expect(placed(await audit(state, parkEarly))).toEqual(rows);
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

// A run that continues from the newest record.
const carryNewest: AuditFlow = async (session) =>
  carryLeftovers(
    session.state,
    newestRecord({...session.options, effects: session.effects})?.leftovers ??
      []
  );

test('a row an older record lists without naming its test is dropped, the recorded row listed for it', async () => {
  const unnamed = {
    class: 'worthiness/delete',
    line: 4,
    path: 'a.test.ts',
    summary: 'does a thing: redundant-with: b.test.ts',
  };

  for (const flow of [parkEarly, carryNewest]) {
    const state = await recordedOnce();
    const {files} = state.effects;
    const recordFile = `${RECORDS}/record-${OTHER_HEAD}.json`;

    files.set(
      recordFile,
      JSON.stringify({
        ...(JSON.parse(files.get(recordFile) ?? '{}') as object),
        leftovers: [unnamed],
      })
    );

    const recorded = files.get(RECORDED) ?? '';

    files.delete(RECORDED);
    expect(placed(await audit(state, flow))).toEqual([]);

    files.set(RECORDED, recorded);
    expect(placed(await audit(state, flow))).toEqual([
      'worthiness/residual a.test.ts:5 does a thing: asserts nothing',
    ]);
  }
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
