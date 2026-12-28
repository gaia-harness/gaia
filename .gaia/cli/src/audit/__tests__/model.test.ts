import {describe, expect, test} from 'vitest';
import {AuditStop, unfinishedPark} from '../audit-stop.js';
import type {DetachedSpec} from '../effects.js';
import {usageBuckets} from '../model-usage.js';
import type {CallSpec, ModelContext} from '../model.js';
import {
  callModel,
  deadlineSecondsFor,
  isVersionAtLeast,
  shapeArguments,
} from '../model.js';
import {snapshotTree} from '../tree-check.js';
import {deferred} from './deferred.js';
import type {FakeEffects} from './fake-effects.js';
import {fakeEffects, modelContext, ok, pendingChild} from './fake-effects.js';

const FOLDER = '/main/.gaia/local/runs/feat/x/audit/t';

const spec = (overrides: Partial<CallSpec> = {}): CallSpec => ({
  deadlineSeconds: 900,
  kind: 'judge',
  label: 'Test',
  prompt: 'distill',
  shape: 'readOnly',
  step: 'distiller-1',
  ...overrides,
});

const contextFor = (effects: FakeEffects): ModelContext =>
  modelContext(effects, FOLDER);

const FILES = {
  auditFolder: '/main/.gaia/local/runs/feat/x/audit/t',
  instructionsFile: '/instructions.md',
  readOnlySettingsFile: '/s.json',
  rootInstructionsFile: '/instructions-root.md',
  writeSettingsFile: '/w.json',
};

// A child that writes `output` as its JSON result and exits `code`.
const childWriting =
  (output: object, code = 0) =>
  (spec_: DetachedSpec, effects: FakeEffects) => {
    effects.files.set(spec_.stdoutFile, JSON.stringify(output));

    return {exited: Promise.resolve({code, signal: null}), pid: 900};
  };

describe('isVersionAtLeast', () => {
  test.each([
    ['2.1.90 (Claude Code)', '2.1.90', true],
    ['2.1.100 (Claude Code)', '2.1.90', true],
    ['2.2.0', '2.1.90', true],
    ['2.1.89 (Claude Code)', '2.1.90', false],
    ['1.9.99', '2.0', false],
    ['', '2.1.90', false],
    ['not a version', '2.1.90', false],
  ])('%s against floor %s is %s', (version, floor, expected) => {
    expect(isVersionAtLeast(version, floor)).toBe(expected);
  });
});

test('deadlineSecondsFor: review takes its own deadline, fix steps twice the default', () => {
  expect(deadlineSecondsFor('review')).toBe(1080);
  expect(deadlineSecondsFor('fixer')).toBe(1800);
  expect(deadlineSecondsFor('security-writer')).toBe(1800);
  expect(deadlineSecondsFor('distiller')).toBe(900);
});

describe('shapeArguments', () => {
  test('a read-only call is restricted to the read tools under the printed settings', () => {
    expect(shapeArguments(spec({model: 'sonnet'}), FILES)).toEqual([
      '--setting-sources',
      'user',
      '--add-dir',
      FILES.auditFolder,
      '--append-system-prompt-file',
      '/instructions.md',
      '--model',
      'sonnet',
      '--permission-mode',
      'dontAsk',
      '--restricted',
      '--tools',
      'Read,Grep,Glob,Bash',
      '--settings',
      '/s.json',
    ]);
  });

  test('only an agent-write call bypasses permissions', () => {
    const write = shapeArguments(spec({shape: 'agentWrite'}), FILES);
    const read = shapeArguments(spec({shape: 'agentRead'}), FILES);

    expect(write).toContain('bypassPermissions');
    expect(read).not.toContain('bypassPermissions');
    expect(read).toContain('dontAsk');
  });

  test('an agent-read call runs under the printed read-only settings, not its own allow list', () => {
    const read = shapeArguments(spec({shape: 'agentRead'}), FILES);

    expect(read.slice(read.indexOf('--settings'))).toEqual([
      '--settings',
      '/s.json',
    ]);
  });

  test.each(['readOnly', 'agentRead', 'agentWrite'] as const)(
    'a %s child loads no project setting source, so the audited branch adds no instructions or hooks',
    (shape) => {
      const argv = shapeArguments(spec({shape}), FILES);

      expect(argv.slice(0, 2)).toEqual(['--setting-sources', 'user']);
      expect(argv[argv.indexOf('--append-system-prompt-file') + 1]).toBe(
        '/instructions.md'
      );
      expect(argv[argv.indexOf('--settings') + 1]).toBe(
        shape === 'agentWrite' ? '/w.json' : '/s.json'
      );
    }
  );

  test.each(['readOnly', 'agentRead', 'agentWrite'] as const)(
    'a %s child can read the audit folder, which an audited worktree does not hold',
    (shape) => {
      const argv = shapeArguments(spec({shape}), FILES);

      expect(argv[argv.indexOf('--add-dir') + 1]).toBe(FILES.auditFolder);
    }
  );

  test.each(['distiller', 'prose-check'])(
    "a %s call gets none of an app's instructions",
    (kind) => {
      const argv = shapeArguments(spec({kind}), FILES);

      expect(argv[argv.indexOf('--append-system-prompt-file') + 1]).toBe(
        '/instructions-root.md'
      );
    }
  );

  test('a merge base with no CLAUDE.md and no rules appends no instructions', () => {
    expect(
      shapeArguments(spec(), {
        auditFolder: '/audit',
        readOnlySettingsFile: '/s.json',
        writeSettingsFile: '/w.json',
      })
    ).not.toContain('--append-system-prompt-file');
  });
});

test('usageBuckets maps the CLI usage to ledger buckets, deriving 5m writes when only a total is given', () => {
  expect(
    usageBuckets({
      'claude-sonnet-5-5': {
        cacheCreationEphemeral1hInputTokens: 30,
        cacheCreationInputTokens: 100,
        cacheReadInputTokens: 7,
        inputTokens: 5,
        outputTokens: 9,
      },
    })
  ).toEqual({
    'claude-sonnet-5-5': {
      cache_read: 7,
      cache_write_1h: 30,
      cache_write_5m: 70,
      fresh_input: 5,
      output: 9,
    },
  });
  expect(usageBuckets(null)).toEqual({});
});

// `isLasting`: the change outlives the call beside; `isEarly`: it is there
// before the reading call starts, and gone before that call ends.
const callBesideAChange = async ({
  isEarly = false,
  isLasting = false,
}: {
  isEarly?: boolean;
  isLasting?: boolean;
}): Promise<unknown> => {
  let isChanged = false;
  const beside = deferred();
  const effects = fakeEffects({
    onRun: ({args}) =>
      isChanged && args.includes('--porcelain') ? ok('?? tmp') : undefined,
    onSpawn: (spec_, fake) => {
      isChanged = !isEarly;
      setTimeout(() => {
        isChanged = isLasting;
        beside.resolve(undefined);
      }, 5);

      return childWriting({result: 'done'})(spec_, fake);
    },
  });

  const context = contextFor(effects);
  const treeBefore = snapshotTree(effects, context.root);

  isChanged = isEarly;

  return callModel(
    context,
    spec({beside: {settled: beside.promise, treeBefore}})
  );
};

describe('callModel', () => {
  test('every child runs claude detached with GAIA_AUDIT_CHILD=1 and its record joins the event log', async () => {
    const effects = fakeEffects({
      onSpawn: childWriting({
        result: 'done',
        session_id: 'child-1',
        structured_output: {requirements: []},
        total_cost_usd: 0.5,
      }),
    });

    const result = await callModel(contextFor(effects), spec());

    expect(effects.spawned).toHaveLength(1);
    expect(effects.spawned[0]?.command).toBe('claude');
    expect(effects.spawned[0]?.env.GAIA_AUDIT_CHILD).toBe('1');
    expect(effects.spawned[0]?.cwd).toBe('/tree');
    expect(result.isOk).toBe(true);
    expect(result.structured).toEqual({requirements: []});
    expect(result.record).toMatchObject({
      cliCostUsd: 0.5,
      exitCode: 0,
      sessionId: 'child-1',
      step: 'distiller-1',
    });
    expect(effects.files.get(`${FOLDER}/events.jsonl`)).toContain(
      '"kind":"model-call"'
    );
  });

  test('a new call that prints nothing is recorded under the id it was started with, and a resume is given none', async () => {
    const effects = fakeEffects();
    const context = contextFor(effects);

    const started = await callModel(context, spec({kind: 'review'}));
    const resumed = await callModel(context, spec({resume: 'earlier'}));

    const [first = [], second = []] = effects.spawned.map(({args}) => args);

    expect(first).toContain('--session-id');
    expect(started.record).toMatchObject({
      sessionId: '',
      unreportedSessionId: first[first.indexOf('--session-id') + 1],
    });
    expect(second).not.toContain('--session-id');
    expect(resumed.record.unreportedSessionId).toBeUndefined();
  });

  test.each([
    ['review', ['--output-format', 'json', '--strict-mcp-config']],
    ['distiller', ['--output-format', 'stream-json', '--verbose']],
    ['pr-review', ['--output-format', 'stream-json', '--verbose']],
    ['fixer', ['--output-format', 'stream-json', '--verbose']],
  ])('a %s call is started with %j', async (kind, expected) => {
    const effects = fakeEffects({onSpawn: childWriting({result: 'done'})});

    await callModel(contextFor(effects), spec({kind}));

    const args = effects.spawned[0]?.args ?? [];
    const start = args.indexOf('--output-format');

    expect(args.slice(start, start + 3)).toEqual(expected);
    expect(args.includes('--verbose')).toBe(kind !== 'review');
  });

  test('a review is read from the message array a verbose user setting turns its output into', async () => {
    const effects = fakeEffects({
      onSpawn: childWriting([
        {session_id: 'child-1', subtype: 'init', type: 'system'},
        {is_error: false, result: '[]', session_id: 'child-1', type: 'result'},
      ]),
    });

    await expect(
      callModel(contextFor(effects), spec({kind: 'review'}))
    ).resolves.toMatchObject({
      isOk: true,
      record: {sessionId: 'child-1'},
      result: '[]',
    });
  });

  test('a named agent runs from the merge-base definition, never the audited tree copy', async () => {
    const effects = fakeEffects({onSpawn: childWriting({result: 'done'})});

    effects.files.set(
      '/machinery/.claude/agents/audit-refuter.md',
      "---\nname: audit-refuter\ndescription: 'Base''s refuter'\nmodel: sonnet\ntools: Bash, Read\n---\n\nRefute it.\n"
    );
    effects.files.set(
      '/tree/.claude/agents/audit-refuter.md',
      '---\nname: audit-refuter\n---\nWeakened.'
    );

    await callModel(contextFor(effects), spec({agent: 'audit-refuter'}));

    const args = effects.spawned[0]?.args ?? [];

    expect(args).toContain('--agent');
    expect(JSON.parse(args[args.indexOf('--agents') + 1] ?? '')).toEqual({
      'audit-refuter': {
        description: "Base's refuter",
        model: 'sonnet',
        prompt: 'Refute it.',
        tools: ['Bash', 'Read'],
      },
    });
  });

  test('a named agent missing from the machinery copy throws instead of falling back', async () => {
    const effects = fakeEffects({onSpawn: childWriting({result: 'done'})});

    await expect(
      callModel(contextFor(effects), spec({agent: 'audit-refuter'}))
    ).rejects.toThrow('cannot read the audit-refuter agent definition');
  });

  test('a failed child whose result names a rate limit is flagged rate-limited', async () => {
    const effects = fakeEffects({
      onSpawn: childWriting(
        {is_error: true, result: 'API Error: 429 rate_limit_error'},
        1
      ),
    });

    const result = await callModel(contextFor(effects), spec());

    expect(result).toMatchObject({isOk: false, isRateLimited: true});
  });

  test.each([
    [
      'a usage limit its text does not name',
      {
        api_error: 'usage_limit_reached',
        api_error_status: 429,
        api_error_type: 'rate_limit_error',
        result: 'Try again later',
      },
      true,
    ],
    [
      'an overloaded API',
      {
        api_error_status: 529,
        api_error_type: 'overloaded_error',
        result: 'Try again later',
      },
      true,
    ],
    [
      'a 529 with no error type, whose text names the overload',
      {
        api_error_status: 529,
        api_error_type: null,
        result:
          'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}',
      },
      true,
    ],
    [
      'another API error whose text mentions a limit',
      {
        api_error_status: 400,
        api_error_type: 'invalid_request_error',
        result: 'the usage limit test failed with 429 lines',
      },
      false,
    ],
    [
      'the five-hour limit, from its text when the fields are empty',
      {
        api_error: null,
        api_error_status: null,
        api_error_type: null,
        result: "You've hit your 5-hour limit · resets 11:20am (Asia/Tokyo)",
      },
      true,
    ],
  ])('a failed child reporting %s', async (_name, output, isRateLimited) => {
    const effects = fakeEffects({
      onSpawn: childWriting({is_error: true, ...output}, 1),
    });

    expect(await callModel(contextFor(effects), spec())).toMatchObject({
      isOk: false,
      isRateLimited,
    });
  });

  test('a child stopped after it printed a successful result keeps its answer', async () => {
    const child = pendingChild(900);
    const effects = fakeEffects({
      onSpawn: (spec_, fake) => {
        fake.files.set(
          spec_.stdoutFile,
          JSON.stringify({is_error: false, result: 'done', type: 'result'})
        );

        return child;
      },
    });
    const calling = callModel(contextFor(effects), spec());

    effects.advance(900_000);
    child.finish(null);

    await expect(calling).resolves.toMatchObject({
      isOk: true,
      isTimedOut: false,
      result: 'done',
    });
  });

  test('a child that exits 0 with no output is cut off, not an answer', async () => {
    const result = await callModel(contextFor(fakeEffects()), spec());

    expect(result).toMatchObject({isCutOff: true, isOk: false});
  });

  test('a failed child with any other error is not rate-limited', async () => {
    const effects = fakeEffects({
      onSpawn: childWriting({is_error: true, result: 'tool failed'}, 1),
    });

    const result = await callModel(contextFor(effects), spec());

    expect(result).toMatchObject({isOk: false, isRateLimited: false});
  });

  test('a read-only call that changes the tree parks the audit', async () => {
    let spawned = false;
    const effects = fakeEffects({
      onRun: ({args}) =>
        spawned && args.includes('--porcelain') ? ok(' M a.ts') : undefined,
      onSpawn: (spec_, fake) => {
        spawned = true;

        return childWriting({result: ''})(spec_, fake);
      },
    });

    await expect(callModel(contextFor(effects), spec())).rejects.toEqual(
      unfinishedPark('a read-only step changed the tree')
    );
  });

  test('a change to the tree that is gone once the call beside it settles passes', async () => {
    await expect(callBesideAChange({})).resolves.toMatchObject({
      result: 'done',
    });
  });

  test('a change already there when the call starts, and gone once the call beside it settles, passes', async () => {
    await expect(callBesideAChange({isEarly: true})).resolves.toMatchObject({
      isOk: true,
    });
  });

  test('a lasting change the call beside says it made itself keeps the answer', async () => {
    let isChanged = false;
    const effects = fakeEffects({
      onRun: ({args}) =>
        isChanged && args.includes('--porcelain') ? ok('?? tmp') : undefined,
      onSpawn: (spec_, fake) => {
        isChanged = true;

        return childWriting({result: 'done'})(spec_, fake);
      },
    });
    const context = contextFor(effects);
    const treeBefore = snapshotTree(effects, context.root);
    const failed = Promise.reject(new Error('it changed the tree'));

    failed.catch(() => {});

    await expect(
      callModel(
        context,
        spec({
          beside: {isOwnTreeChange: () => true, settled: failed, treeBefore},
        })
      )
    ).resolves.toMatchObject({result: 'done'});
  });

  test('a change to the tree still there once the call beside it settles parks', async () => {
    await expect(callBesideAChange({isLasting: true})).rejects.toEqual(
      unfinishedPark('a read-only step changed the tree')
    );
  });

  test('a call that trips the tree check still hands its record to the session', async () => {
    let spawned = false;
    const records: string[] = [];
    const effects = fakeEffects({
      onRun: ({args}) =>
        spawned && args.includes('--porcelain') ? ok(' M a.ts') : undefined,
      onSpawn: (spec_, fake) => {
        spawned = true;

        return childWriting({result: '', session_id: 'child-9'})(spec_, fake);
      },
    });

    await expect(
      callModel(
        {
          ...contextFor(effects),
          onRecord: (record) => records.push(record.sessionId),
        },
        spec()
      )
    ).rejects.toBeInstanceOf(AuditStop);
    expect(records).toEqual(['child-9']);
  });

  test('a write call may change the tree', async () => {
    let spawned = false;
    const effects = fakeEffects({
      onRun: ({args}) =>
        spawned && args.includes('--porcelain') ? ok(' M a.ts') : undefined,
      onSpawn: (spec_, fake) => {
        spawned = true;

        return childWriting({result: 'fixed'})(spec_, fake);
      },
    });

    const result = await callModel(
      contextFor(effects),
      spec({kind: 'fixer', shape: 'agentWrite', step: 'fixer-1'})
    );

    expect(result.isOk).toBe(true);
  });
});
