import {describe, expect, test, vi} from 'vitest';
import type {CallResult, CallSpec} from '../model.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {runWorthiness} from '../worthiness.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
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

const element = (route: string, extra: object = {}): object => ({
  artifact: null,
  file: 'a.test.ts',
  firstLine: 5,
  fullName: 'does a thing',
  route,
  signal: 'test',
  ...extra,
});

const setup = (options: {
  /** The evaluator commits, moving HEAD. */
  isCommitting?: boolean;
  recordExit?: number;
  /** An exit code fails the step; a string is its raw stdout. */
  routes: (number | object[] | string)[];
}): {
  calls: Omit<CallSpec, 'deadlineSeconds'>[];
  context: FlowContext;
  effects: FakeEffects;
  verbs: string[];
} => {
  const verbs: string[] = [];
  const routes = [...options.routes];
  let head = 'a'.repeat(40);
  const effects = fakeEffects({
    onRun: (call: RunCall) => {
      if (call.command === 'git') {
        return call.args.includes('HEAD') ? ok(`${head}\n`) : ok();
      }

      const verb = call.args[1] ?? '';

      verbs.push(verb);

      if (verb === 'route') {
        const next = routes.shift() ?? [];

        if (typeof next === 'string') return ok(next);

        return typeof next === 'number' ?
            fail('extractor refused', next)
          : ok(JSON.stringify(next));
      }

      if (verb === 'record' && options.recordExit !== undefined) {
        return fail('missing verdict', options.recordExit);
      }

      return ok();
    },
  });
  const calls: Omit<CallSpec, 'deadlineSeconds'>[] = [];

  effects.files.set(
    '/machinery/.gaia/audit/prompts/worthiness.md',
    'Verdict file: {{VERDICT_FILE}} (a JSON file)\n{{TESTS}}\n'
  );

  const context: FlowContext = {
    auditFolder: '/audit',
    base: 'base',
    briefFile: '/brief.md',
    call: async (spec) => {
      calls.push(spec);

      if (options.isCommitting) head = 'b'.repeat(40);

      return {
        isOk: true,
        isRateLimited: false,
        record: {} as CallResult['record'],
        result: '',
        structured: undefined,
      };
    },
    effects,
    hasRequirements: true,
    isMaintainerRepo: true,
    isUnattendedAutonomy: false,
    machineryRoot: '/machinery',
    mainRoot: '/main',
    pr: 7,
    preAuditHead: 'a'.repeat(40),
    root: '/tree',
    runFolder: '/run',
    state: emptyAuditState(),
    temporaryRoot: '/tmp-root',
  };

  return {calls, context, effects, verbs};
};

describe('runWorthiness', () => {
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
        summary: 'does a thing: asserts nothing',
        test: {fullName: 'does a thing', signal: 'test'},
      },
      {
        class: 'worthiness/delete',
        line: 5,
        path: 'a.test.ts',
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

  test('takes a new verdict on the unchanged test', async () => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const state = await recordedOnce();

    state.effects.files.delete(RECORDED);
    state.effects.files.set(
      '/machinery/.gaia/audit/prompts/worthiness.md',
      '{{VERDICT_FILE}} {{TESTS}}'
    );
    state.routes = [
      [routed(codeTest(), 'evaluate', '')],
      [routed(codeTest(), 'delete', 'redundant')],
    ];

    const rows = await audit(state, async (session) =>
      worthinessPass({
        ...session,
        call: (async () => ({isOk: true})) as unknown as typeof session.call,
      })
    );

    expect(placed(rows)).toEqual([
      'worthiness/delete a.test.ts:5 does a thing: redundant',
    ]);
  });
});
