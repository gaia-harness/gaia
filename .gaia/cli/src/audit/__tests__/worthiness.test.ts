import {describe, expect, test, vi} from 'vitest';
import {absorbReReport} from '../re-report.js';
import type {AuditFlow} from '../session.js';
import {TEST_VALUE_SOURCE} from '../state.js';
import {runWorthiness} from '../worthiness-pass.js';
import {finding} from './comment-fixtures.js';
import {
  audit,
  codeTest,
  FIRST_ROW,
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

const OLD = element('fix', {artifact: 'no test\nasserts the focus'});

const tightened = (
  options: Parameters<typeof setup>[0]
): ReturnType<typeof setup> => {
  const fixture = setup(options);

  fixture.context.state.findings = [
    finding({
      failureScenario: 'no test\nasserts the focus',
      file: 'a.test.ts',
      outcome: 'fixed',
      source: TEST_VALUE_SOURCE,
      testName: 'does a thing',
    }),
  ];

  return fixture;
};

describe('runWorthiness', () => {
  test("a fix review's re-report reopens a weak test this pass recorded first", async () => {
    const {context} = tightened({routes: [[OLD], [OLD]]});

    await runWorthiness(context);
    const [weak] = context.state.findings;

    expect(weak?.outcome).toBe('recorded');

    absorbReReport(context, {file: 'a.test.ts', id: weak?.id}, undefined);

    expect(weak?.outcome).toBe('open');
  });

  test('leaves a weak test the fix review reopened first open, though its verdict keeps it', async () => {
    const {context} = tightened({routes: [[element('keep')]]});
    const [weak] = context.state.findings;

    absorbReReport(context, {file: 'a.test.ts', id: weak?.id}, undefined);
    await runWorthiness(context);

    expect(weak?.outcome).toBe('open');
  });

  test('evaluates, records, routes again, and leaves a keep alone', async () => {
    const {calls, context, effects, verbs} = setup({
      routes: [[element('evaluate')], [element('keep')]],
    });

    await runWorthiness(context);

    expect(verbs).toEqual(['prune', 'route', 'record', 'route']);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      agent: 'worthiness-evaluator',
      kind: 'worthiness',
      shape: 'agentWrite',
    });
    expect(calls[0]?.prompt).toContain('Test: a.test.ts › does a thing');
    expect(effects.files.has('/audit/worthiness/route.json')).toBe(true);
    expect(context.state.leftovers).toEqual([]);
  });

  test('the pass after a later fix asks only about a test with no verdict, in files of its own', async () => {
    const other = {fullName: 'another'};
    const {calls, context, effects} = tightened({
      routes: [
        [element('keep'), element('evaluate', other)],
        [element('keep'), element('delete', other)],
      ],
    });

    context.state.testValue = {checked: 1, recorded: 1};
    await runWorthiness(context, {isAfterLaterFix: true});

    expect(calls).toHaveLength(1);
    expect(calls[0]?.prompt).toContain('Test: a.test.ts › another');
    expect(calls[0]?.prompt).not.toContain('does a thing');
    expect(effects.files.has('/audit/worthiness/route.json')).toBe(false);
    expect(context.state.testValue).toEqual({checked: 2, recorded: 2});
  });

  test('each pass after a later fix has files of its own', async () => {
    const later = element('evaluate', {fullName: 'another'});
    const {calls, context, effects} = setup({
      routes: [[later], [later], [later], [later]],
    });

    await runWorthiness(context, {isAfterLaterFix: true});
    // What the driver's own call leaves behind.
    effects.files.set(`/audit/calls/${calls[0]?.step}.prompt.txt`, '');
    await runWorthiness(context, {isAfterLaterFix: true});

    const files = calls.map(
      ({prompt}) => /Verdict file: (\S+)/.exec(prompt)?.[1]
    );

    expect(files).toHaveLength(2);
    expect(new Set(files).size).toBe(2);
  });

  test("a second try starts without the first one's verdict file", async () => {
    const {calls, context, effects} = setup({
      routes: [[element('evaluate')], [element('keep')]],
    });

    await runWorthiness(context);

    const [call] = calls;
    const verdictFile = /Verdict file: (\S+)/.exec(call?.prompt ?? '')?.[1];

    expect(call?.prepareRetry?.()).toBe(call?.prompt);
    expect(effects.runs.at(-1)).toMatchObject({
      args: ['-f', '--', verdictFile],
      command: 'rm',
    });
  });

  test('parks when the evaluator changes the tree', async () => {
    const {context, verbs} = setup({
      isCommitting: true,
      routes: [[element('evaluate')]],
    });

    await expect(runWorthiness(context)).rejects.toMatchObject({
      message: 'the worthiness evaluator changed the tree',
      verdict: 'parked',
    });
    expect(verbs).not.toContain('record');
  });

  test('turns a fix and a delete verdict into leftovers without editing', async () => {
    const {context, verbs} = setup({
      routes: [
        [element('evaluate'), element('evaluate', {fullName: 'other'})],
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

  test('a test still routed to evaluate after the evaluator ran counts as unjudged, not checked', async () => {
    const {context} = setup({
      routes: [
        [element('evaluate'), element('evaluate', {fullName: 'other'})],
        [element('keep'), element('evaluate', {fullName: 'other'})],
      ],
    });

    await runWorthiness(context);

    expect(context.state.testValue).toEqual({
      checked: 1,
      recorded: 0,
      unjudged: 1,
    });
    expect(context.state.leftovers).toEqual([]);
  });

  test('records a record failure and carries on', async () => {
    const {context} = setup({
      recordExit: 1,
      routes: [[element('evaluate')], [element('evaluate')]],
    });

    await runWorthiness(context);

    expect(context.state.tests.join('\n')).toContain(
      'its record step exited 1'
    );
  });

  describe('a weak test marked fixed, its own content unchanged', () => {
    test('is asked about again, with the earlier complaint', async () => {
      const {calls, context} = tightened({routes: [[OLD], [element('keep')]]});

      await runWorthiness(context);

      expect(calls[0]?.prompt).toContain(
        'Test: a.test.ts › does a thing\nEarlier complaint: no test asserts the focus\n'
      );
      expect(context.state.testValue).toEqual({checked: 1, recorded: 0});
    });

    test('is not published on the old verdict when no new one is recorded', async () => {
      const {context, verbs} = tightened({
        recordExit: 1,
        routes: [[OLD], [OLD]],
      });

      await runWorthiness(context);

      expect(context.state.findings[0]?.outcome).toBe('fixed');
      expect(context.state.leftovers).toEqual([]);
      expect(verbs).not.toContain('settle');
      expect(context.state.testValue).toEqual({
        checked: 0,
        notJudgedAgain: 1,
        recorded: 0,
      });
    });
  });

  test('the pass after a later fix asks again about a complaint the pass before it got no verdict on', async () => {
    const {calls, context, verbs} = tightened({
      recordExit: 1,
      routes: [[OLD], [OLD], [OLD], [OLD]],
    });

    await runWorthiness(context);
    await runWorthiness(context, {isAfterLaterFix: true});

    expect(calls).toHaveLength(2);
    expect(context.state.leftovers).toEqual([]);
    expect(verbs).not.toContain('settle');
  });

  test('asks again about a weak verdict older than its file when no review of the run did', async () => {
    const {calls, context} = setup({
      routes: [
        [
          element('delete', {
            artifact: 'a copy',
            judgedAt: '2026-01-02T00:00:00Z',
          }),
        ],
        [element('keep')],
      ],
    });

    await runWorthiness(context);

    expect(calls[0]?.prompt).toContain('Earlier complaint: a copy\n');
    expect(context.state.leftovers).toEqual([]);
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

  test.each(['open', 'recorded', 'scope-exceeded'] as const)(
    'closes a weak test left %s and now judged a keep, naming the commit its thread is answered with',
    async (outcome) => {
      const {context} = tightened({
        routes: [[element('evaluate')], [element('keep')]],
      });

      for (const one of context.state.findings) one.outcome = outcome;

      await runWorthiness(context);

      expect(context.state.findings[0]?.outcome).toBe('fixed');
      expect(context.state.findings[0]?.fixCommit).toBeTruthy();
    }
  );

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

  test('keeps a second-route failure after evaluating', async () => {
    const {calls, context} = setup({routes: [[element('evaluate')], 4]});

    await runWorthiness(context);

    expect(calls).toHaveLength(1);
    expect(context.state.testValue).toEqual({
      failure: 'its route step exited 4',
    });
  });
});

// A worthiness pass whose evaluator answers.
const evaluating: AuditFlow = async (session) =>
  worthinessPass({
    ...session,
    call: (async () => ({isOk: true})) as unknown as typeof session.call,
  });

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
    const PROMPT = '/machinery/.gaia/audit/prompts/worthiness.md';
    const deleted = [routed(codeTest(), 'delete', 'redundant')];
    const toEvaluate = [routed(codeTest(), 'evaluate', '')];
    const NEW_ROW = 'worthiness/delete a.test.ts:5 does a thing: redundant';

    const fixRowWithLostFile = async (): Promise<World> => {
      vi.spyOn(process.stdout, 'write').mockReturnValue(true);
      const state = await recordedOnce();

      state.effects.files.delete(RECORDED);
      state.effects.files.set(PROMPT, '{{VERDICT_FILE}} {{TESTS}}');

      return state;
    };

    test('this run gave the unchanged test', async () => {
      const state = await fixRowWithLostFile();

      state.routes = [toEvaluate, deleted];

      expect(placed(await audit(state, evaluating))).toEqual([NEW_ROW]);
    });

    test('this run gave for the same reason as the last', async () => {
      const state = await fixRowWithLostFile();

      state.routes = [
        toEvaluate,
        [routed(codeTest(), 'delete', 'asserts nothing')],
      ];

      expect(placed(await audit(state, evaluating))).toEqual([
        'worthiness/delete a.test.ts:5 does a thing: asserts nothing',
      ]);
    });

    test('stored before the run', async () => {
      const state = await fixRowWithLostFile();

      state.routes = [deleted];

      expect(placed(await audit(state, worthinessPass))).toEqual([NEW_ROW]);
    });

    test('stored by a run whose second route call failed', async () => {
      const state = await fixRowWithLostFile();

      // Not a list, so the route call fails once the verdict is stored.
      state.routes = [toEvaluate, {} as object[]];
      expect(placed(await audit(state, evaluating))).toEqual([FIRST_ROW]);

      state.effects.files.delete(RECORDED);
      state.routes = [deleted];
      expect(placed(await audit(state, evaluating))).toEqual([NEW_ROW]);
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
