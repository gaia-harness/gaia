import {describe, expect, test, vi} from 'vitest';
import type {AuditFlow} from '../session.js';
import type {Finding} from '../state.js';
import {TEST_VALUE_SOURCE} from '../state.js';
import {runWorthiness} from '../worthiness-pass.js';
import {refreshTestRows} from '../worthiness-recorded.js';
import {testOf} from '../worthiness-route.js';
import type {RouteElement} from '../worthiness-route.js';
import {keepJudgedTests} from '../worthiness.js';
import type {FakeEffects} from './fake-effects.js';
import {
  audit,
  codeTest,
  parkEarly,
  placed,
  RECORDED,
  recordedLine,
  recordedOnce,
  route as routed,
  world,
  worthinessPass,
} from './test-rows-world.js';
import type {World} from './test-rows-world.js';
import {element, setup} from './worthiness-flow-world.js';

// A weak verdict older than the last change to its file.
const STALE = element('delete', {
  artifact: 'a copy',
  judgedAt: '2026-01-02T00:00:00Z',
});

const recordedVerdicts = ({files}: FakeEffects): unknown =>
  JSON.parse(files.get('/audit/unjudged/verdicts.json') ?? '[]');

const WEAK_BEFORE_FIX = {
  artifact: 'asserts nothing',
  authored: true,
  file: 'a.test.ts',
  firstLine: 5,
  fullName: 'does a thing',
  route: 'fix',
  signal: 'test',
  verdict: 'fix',
} as const;

const fixedWeakTest = (): Finding => ({
  category: 'worthiness/fix',
  failureScenario: 'asserts nothing',
  file: 'a.test.ts',
  id: 'test-value#1',
  isSecurity: false,
  notes: [],
  outcome: 'fixed',
  severity: 'Minor',
  source: TEST_VALUE_SOURCE,
  summary: 'Weak test: does a thing',
  testName: 'does a thing',
});

describe('a run that parks before its last pass', () => {
  test.each([
    ['lists a weak test its fix left as it was', 'test', 1],
    ['keeps a rewritten weak test as fixed', 'rewritten', 0],
  ])('%s', (_name, signal, rows) => {
    const {context} = setup({routes: [[element('fix', {signal})]]});

    context.state.judgedTests = [WEAK_BEFORE_FIX];
    context.state.findings = [fixedWeakTest()];

    refreshTestRows(context);

    expect(context.state.leftovers).toHaveLength(rows);
    expect(context.state.findings).toHaveLength(1 - rows);
  });

  test('keeps a rewritten weak test as fixed once the last pass has read it again', async () => {
    const rewritten = element('evaluate', {signal: 'rewritten'});
    const {context} = setup({routes: [[rewritten], [rewritten]]});

    context.state.judgedTests = [WEAK_BEFORE_FIX];
    context.state.findings = [fixedWeakTest()];

    await runWorthiness(context);
    refreshTestRows(context);

    expect(context.state.leftovers).toEqual([]);
    expect(context.state.findings).toHaveLength(1);
  });

  test('lists no weak test from a tree whose HEAD the run did not leave', () => {
    const {context} = setup({routes: [[element('fix')]]});

    context.preAuditHead = 'c'.repeat(40);
    context.state.judgedTests = [WEAK_BEFORE_FIX];
    context.state.findings = [fixedWeakTest()];

    refreshTestRows(context);

    expect(context.state.leftovers).toEqual([]);
    expect(context.state.findings).toHaveLength(1);
  });
});

describe('runWorthiness', () => {
  test('records a test with no verdict as not judged, with no model call, and leaves a keep alone', async () => {
    const {calls, context, effects, verbs} = setup({
      routes: [[element('keep'), element('evaluate', {fullName: 'other'})]],
    });

    await runWorthiness(context);

    expect(verbs).toEqual(['prune', 'route', 'record']);
    expect(calls).toHaveLength(0);
    expect(recordedVerdicts(effects)).toEqual([
      {
        artifact: 'no test judge has read it since it last changed',
        file: 'a.test.ts',
        fullName: 'other',
        signal: 'test',
        verdict: 'unjudged',
      },
    ]);
    // `--expect` would make the step refuse this verdict.
    expect(
      effects.runs.find(({args}) => args.includes('record'))?.args
    ).not.toContain('--expect');
    expect(context.state.testValue).toEqual({
      checked: 1,
      recorded: 0,
      unjudged: 1,
    });
    expect(context.state.leftovers).toEqual([]);
  });

  test('says so when the test judge of this run gave no verdict', async () => {
    const {context, effects} = setup({routes: [[element('evaluate')]]});

    context.state.judgedTests = [
      {
        file: 'a.test.ts',
        fullName: 'does a thing',
        isNewVerdict: true,
        route: 'evaluate',
        signal: 'test',
      },
    ];
    await runWorthiness(context);

    expect(recordedVerdicts(effects)).toMatchObject([
      {artifact: 'the test judge gave no verdict'},
    ]);
  });

  test('counts a test the ledger already holds as not judged, and writes no second line', async () => {
    const {context, verbs} = setup({
      routes: [[element('evaluate', {verdict: 'unjudged'})]],
    });

    await runWorthiness(context);

    expect(verbs).not.toContain('record');
    expect(context.state.testValue).toEqual({
      checked: 0,
      recorded: 0,
      unjudged: 1,
    });
  });

  test('the pass after a later fix adds its leftovers to those of the pass before it', async () => {
    const {context} = setup({
      routes: [[element('keep'), element('delete', {fullName: 'another'})]],
    });

    context.state.testValue = {checked: 1, recorded: 1};
    await runWorthiness(context, {isAfterLaterFix: true});

    expect(context.state.testValue).toEqual({checked: 2, recorded: 2});
  });

  test('turns a fix and a delete verdict into leftovers without editing', async () => {
    const {context, verbs} = setup({
      routes: [
        [
          element('fix', {artifact: 'asserts nothing'}),
          element('delete', {artifact: 'redundant', fullName: 'other'}),
        ],
      ],
    });

    await runWorthiness(context);

    expect(context.state.leftovers).toEqual([
      {
        class: 'worthiness/fix',
        line: 5,
        path: 'a.test.ts',
        raisedAt: 'a'.repeat(40),
        summary: 'does a thing: asserts nothing',
        test: {fullName: 'does a thing', signal: 'test'},
      },
      {
        class: 'worthiness/delete',
        line: 5,
        path: 'a.test.ts',
        raisedAt: 'a'.repeat(40),
        summary: 'other: redundant',
        test: {fullName: 'other', signal: 'test'},
      },
    ]);
    expect(verbs.filter((verb) => verb === 'settle')).toHaveLength(2);
    expect(context.state.testValue).toEqual({checked: 2, recorded: 2});
  });

  test('a record step that refuses the verdict does not park, and the summary says what to do', async () => {
    const {context} = setup({
      recordExit: 3,
      routes: [[element('evaluate')]],
    });

    await runWorthiness(context);

    expect(context.state.tests).toEqual([
      '1 changed test could not be recorded as not judged: the record step exited 3. The merge refuses until each has a verdict, by .claude/skills/gaia/references/worthiness-step.md.',
    ]);
    expect(context.state.testValue).toMatchObject({unjudged: 1});
  });

  test('keeps one note for the tests it could not record, with the latest count', async () => {
    const {context} = setup({
      recordExit: 3,
      routes: [
        [element('evaluate')],
        [element('evaluate'), element('evaluate', {fullName: 'other'})],
      ],
    });

    await runWorthiness(context);
    await runWorthiness(context, {isAfterLaterFix: true});

    expect(context.state.tests).toHaveLength(1);
    expect(context.state.tests[0]).toMatch(/^2 changed tests could not be/);
  });

  test('does not publish a weak verdict older than its file, in this pass or the one after a later fix', async () => {
    const {calls, context, verbs} = setup({routes: [[STALE], [STALE]]});

    await runWorthiness(context);
    await runWorthiness(context, {isAfterLaterFix: true});

    expect(calls).toHaveLength(0);
    expect(context.state.leftovers).toEqual([]);
    expect(verbs).not.toContain('settle');
    // Its stored verdict already answers the merge gate.
    expect(verbs).not.toContain('record');
    expect(context.state.testValue).toEqual({
      checked: 0,
      notJudgedAgain: 1,
      recorded: 0,
    });
  });

  test('does not ask again about a settled test with a verdict older than its file', async () => {
    const {calls, context, verbs} = setup({
      routes: [
        [
          element('settled', {
            artifact: 'asserts nothing',
            judgedAt: '2026-01-02T00:00:00Z',
          }),
        ],
      ],
    });

    await runWorthiness(context);

    expect(calls).toHaveLength(0);
    expect(verbs).not.toContain('settle');
    expect(context.state.leftovers).toEqual([]);
  });

  test('records a route failure and does not park', async () => {
    const {calls, context} = setup({routes: [3]});

    await runWorthiness(context);

    expect(calls).toHaveLength(0);
    expect(context.state.testValue).toEqual({
      failure: 'its route step exited 3',
    });
  });

  test('a route step that exits 0 with output that does not parse says so', async () => {
    const {context} = setup({routes: ['not json']});

    await runWorthiness(context);

    expect(context.state.testValue).toEqual({
      failure: "its route step's output did not parse",
    });
  });
});

const fixRowWithLostFile = async (): Promise<World> => {
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const state = await recordedOnce();

  state.effects.files.delete(RECORDED);

  return state;
};

// The last pass of a run whose test judge gave the first test's verdict.
const passAfterJudge: AuditFlow = async (session) => {
  const judged = routed(
    codeTest(),
    'delete',
    'asserts nothing'
  ) as RouteElement;

  keepJudgedTests(session, [judged], new Set([testOf(judged)]));
  await worthinessPass(session);
};

describe('a recorded row’s class', () => {
  test('holds when the file is lost and a later run routes its test again', async () => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const state = world();
    const {files} = state.effects;

    files.set(RECORDED, `${recordedLine(codeTest(), 'criterion 2: late')}\n`);

    const rows = placed(await audit(state, parkEarly));

    files.delete(RECORDED);
    state.routes = [[routed(codeTest(), 'fix', 'criterion 2: late')]];

    expect(placed(await audit(state, worthinessPass))).toEqual(rows);
  });

  describe('follows a new verdict', () => {
    const deleted = [routed(codeTest(), 'delete', 'redundant')];
    const NEW_ROW = 'worthiness/delete a.test.ts:5 does a thing: redundant';

    test('this run gave for the same reason as the last', async () => {
      const state = await fixRowWithLostFile();

      state.routes = [[routed(codeTest(), 'delete', 'asserts nothing')]];

      expect(placed(await audit(state, passAfterJudge))).toEqual([
        'worthiness/delete a.test.ts:5 does a thing: asserts nothing',
      ]);
    });

    test('stored before the run', async () => {
      const state = await fixRowWithLostFile();

      state.routes = [deleted];

      expect(placed(await audit(state, worthinessPass))).toEqual([NEW_ROW]);
    });
  });

  test('goes when a later record gives the row another reason', async () => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const state = await recordedOnce();

    state.effects.files.set(
      RECORDED,
      `${recordedLine(codeTest(), 'criterion 2: late')}\n`
    );

    expect(placed(await audit(state, worthinessPass))).toEqual([
      'worthiness/residual a.test.ts:5 does a thing: criterion 2: late',
    ]);
  });

  test('holds through a new reason while no verdict gave it', async () => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const state = world();
    const {files} = state.effects;

    files.set(RECORDED, `${recordedLine(codeTest(), 'criterion 2: late')}\n`);
    await audit(state, parkEarly);

    files.delete(RECORDED);
    state.routes = [[routed(codeTest(), 'fix', 'asserts nothing')]];

    expect(placed(await audit(state, worthinessPass))).toEqual([
      'worthiness/residual a.test.ts:5 does a thing: asserts nothing',
    ]);
  });
});
