import {describe, expect, test} from 'vitest';
import type {ProcessResult} from '../../util/run-process.js';
import {renderComment} from '../comment.js';
import {FixAbandoned} from '../fix-abandoned.js';
import {writeDispositions} from '../fix-dispositions.js';
import {runFix} from '../fix.js';
import type {CallResult} from '../model.js';
import {runProseCheck} from '../prose-check.js';
import type {FlowContext} from '../state.js';
import {summary} from './comment-fixtures.js';
import type {RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const PROMPT = '/machinery/.gaia/audit/prompts/prose-check.md';

const noFix = async (): Promise<never> => {
  throw new Error('no fix is expected');
};

const noSteps = {runFix: noFix, runGate: noFix};

const LISTER = '/machinery/.gaia/scripts/prose-neighbours.mjs';

// A tree whose HEAD is `head`, with the prompt present unless told otherwise.
const contextAt = (
  head: string,
  answer: unknown,
  hasPrompt = true
): {calls: string[]; context: FlowContext} => {
  const effects = fakeEffects({
    onRun: (call) => {
      if (call.command === 'node') {
        return ok('{"neighbours": [], "truncated": false}\n');
      }

      return call.command === 'git' && call.args.includes('rev-parse') ?
          ok(`${head}\n`)
        : undefined;
    },
  });

  if (hasPrompt) effects.files.set(PROMPT, 'Read `git diff {{RANGE}}`.');
  effects.files.set(LISTER, '');

  const calls: string[] = [];
  const context = flowContext(
    effects,
    async (spec) => {
      calls.push(spec.step);

      return {
        isOk: true,
        isRateLimited: false,
        result: '',
        structured: answer,
      } as CallResult;
    },
    {isWordingAsked: true}
  );

  return {calls, context};
};

describe('runProseCheck', () => {
  test('a run that committed nothing makes no call', async () => {
    const {calls, context} = contextAt('head-1', {findings: []});

    await runProseCheck(context, 'head-1', noSteps);
    expect(calls).toEqual([]);
  });

  test('a run nobody asked to check wording makes no call', async () => {
    const {calls, context} = contextAt('head-2', {findings: []});

    context.isWordingAsked = false;
    await runProseCheck(context, 'head-1', noSteps);
    expect(calls).toEqual([]);
  });

  test('a run whose only review is this check makes it unasked', async () => {
    const {calls, context} = contextAt('head-2', {findings: []});

    context.isWordingAsked = false;
    context.state.tier = {
      ancestor: 'head-1',
      isSpecialistSeed: false,
      paths: ['a.ts'],
      priorFindings: [],
      reason: 'r',
      tier: 'prose',
    };
    await runProseCheck(context, 'head-1', noSteps);
    expect(calls).toHaveLength(1);
  });

  test('an answer that names no criterion of the prompt parks', async () => {
    const {context} = contextAt('head-2', {
      findings: [
        {criterion: '3. brief', file: 'a.ts', fix: 'cut', line: 1, text: 'x'},
      ],
    });

    await expect(runProseCheck(context, 'head-1', noSteps)).rejects.toThrow(
      'the prose check did not answer'
    );
  });

  test('a committed prose fix the final gate fails on parks', async () => {
    const {context} = contextAt('head-2', {
      findings: [
        {criterion: 'brief', file: 'a.ts', fix: 'cut', line: 1, text: 'long'},
      ],
    });
    const tiers: string[] = [];

    await expect(
      runProseCheck(context, 'head-1', {
        runFix: async () => ({
          after: 'c1',
          before: 'c0',
          heldOut: [],
          isCommitted: true,
        }),
        runGate: async (_context, tier) => {
          tiers.push(tier);

          return {failedStep: 'e2e', isPassing: false, logFile: '/gate.log'};
        },
      })
    ).rejects.toMatchObject({
      isUnfinishedOnly: false,
      message: 'final gate: e2e',
    });
    expect(tiers).toEqual(['final']);
  });

  test('a finding with no replacement text orders a deletion, and its row says so', async () => {
    const {context} = contextAt('head-2', {
      findings: [
        {criterion: 'truthful', file: 'a.ts', fix: ' ', line: 1, text: 'old'},
      ],
    });

    await runProseCheck(context, 'head-1', {
      runFix: async () => ({
        after: 'head-2',
        before: 'head-2',
        heldOut: [],
        isCommitted: false,
      }),
      runGate: noFix,
    });

    const [finding] = context.state.findings;

    expect(finding?.direction).toContain('Delete that text');
    expect(finding?.summary).toMatch(/Fix: delete it$/);
  });

  test('a finding left in the code shows its replacement as the suggested fix', async () => {
    const {context} = contextAt('head-2', {
      findings: [
        {
          criterion: 'brief',
          file: 'a.ts',
          fix: 'Cut the sentence.',
          line: 1,
          text: 'long',
        },
      ],
    });

    await runProseCheck(context, 'head-1', {
      runFix: async () => ({
        after: 'c1',
        before: 'c0',
        heldOut: [],
        isCommitted: true,
      }),
      runGate: noFix,
    }).catch(() => undefined);

    const comment = renderComment(
      summary({
        leftovers: context.state.findings.map((left) => ({
          class: 'audit-recorded',
          impact: left.failureScenario,
          line: left.line ?? 0,
          path: left.file,
          summary: left.summary,
        })),
      })
    );

    expect(comment).toContain('**Suggested fix:** Cut the sentence.');
    expect(comment).toContain('**Impact:** not given by the review');
  });

  test('the fixer is handed the replacement itself', async () => {
    const {context} = contextAt('head-2', {
      findings: [
        {
          criterion: 'brief',
          file: 'a.ts',
          fix: 'Start the line with Fix: every time.',
          line: 1,
          text: 'long',
        },
      ],
    });
    const briefed: string[] = [];

    await runProseCheck(context, 'head-1', {
      runFix: async (fixContext, _label, findings) => {
        writeDispositions(fixContext, '/dispositions.json', {
          findings,
          round: 1,
          tree: 'tree',
        });
        briefed.push(fixContext.effects.readFile('/dispositions.json') ?? '');

        return {after: 'c1', before: 'c0', heldOut: [], isCommitted: true};
      },
      runGate: async () => ({isPassing: true, logFile: '/gate.log'}),
    });

    const {entries} = JSON.parse(briefed[0] ?? '') as {
      entries: {direction: string}[];
    };

    expect(entries[0]?.direction).toContain(
      'Start the line with Fix: every time.'
    );
    expect(entries[0]?.direction).not.toContain('failure_mode');
  });

  test('a prose finding a committed fix left is recorded, not parked', async () => {
    const {context} = contextAt('head-2', {
      findings: [
        {criterion: 'brief', file: 'a.ts', fix: 'cut', line: 1, text: 'long'},
      ],
    });
    const fixed: string[][] = [];

    await runProseCheck(context, 'head-1', {
      runFix: async (_context, _label, findings) => {
        fixed.push(findings.map((finding) => finding.outcome));

        return {after: 'c1', before: 'c0', heldOut: [], isCommitted: true};
      },
      runGate: async () => ({isPassing: true, logFile: '/gate.log'}),
    });

    // Each round's finding gets one fix attempt, then is recorded.
    expect(fixed).toEqual([['open'], ['open']]);
    expect(context.state.findings.map((finding) => finding.outcome)).toEqual([
      'recorded',
      'recorded',
      'recorded',
    ]);
    expect(context.state.findings[0]?.notes).toEqual([
      'prose check: recorded, its fix left it',
    ]);
    expect(context.state.findings[2]?.notes).toEqual([
      'prose check: recorded, still found on the last prose check',
    ]);
  });

  test('runs sharing one budget spend its checks, then park', async () => {
    const {calls, context} = contextAt('head-2', {
      findings: [
        {criterion: 'brief', file: 'a.ts', fix: 'cut', line: 1, text: 'long'},
      ],
    });
    context.proseBudget = {checksLeft: 1};
    let fixes = 0;

    // A loop whose first check is the last still gives its finding one fix.
    await runProseCheck(context, 'head-1', {
      runFix: async () => {
        fixes += 1;

        return {after: 'c1', before: 'c0', heldOut: [], isCommitted: true};
      },
      runGate: async () => ({isPassing: true, logFile: '/gate.log'}),
    });
    expect(fixes).toBe(1);
    expect(context.state.findings.map((finding) => finding.outcome)).toEqual([
      'recorded',
    ]);
    await expect(runProseCheck(context, 'head-1', noSteps)).rejects.toThrow(
      'no rounds left'
    );
    expect(calls).toEqual(['prose-check-head-1']);
  });

  test('a prose fix that commits nothing records its findings, never the raw output', async () => {
    const {context} = contextAt('head-2', {
      findings: [
        {criterion: 'brief', file: 'a.ts', fix: 'cut', line: 1, text: 'long'},
      ],
    });

    await runProseCheck(context, 'head-1', {
      runFix: async () => ({
        abandoned: new FixAbandoned(
          'commit refused: SECRET-HOOK-OUTPUT /some/path',
          'commit refused'
        ),
        after: 'c0',
        before: 'c0',
        heldOut: [],
        isCommitted: false,
      }),
      runGate: noFix,
    });

    const [left] = context.state.findings;

    expect(left?.outcome).toBe('recorded');
    expect(left?.notes).toEqual([
      'prose check: recorded, its fix committed nothing',
    ]);
    expect(JSON.stringify(context.state)).not.toContain('SECRET-HOOK-OUTPUT');
  });

  test.each([
    ['git add', 'git add refused'],
    ['a commit hook', 'commit refused'],
    ['the fix verifier', 'the fix verifier refused it'],
    ['a failed git grep', 'the approved wording check could not run'],
  ] as const)(
    'a fix %s refused records its finding and shows only its public label',
    async (source, label) => {
      const raw = 'SECRET-OUTPUT /private/diverted-file.ts';
      const world = newWorld({
        addExit: source === 'git add' ? 128 : 0,
        commitExit: source === 'a commit hook' ? 1 : 0,
        verdicts:
          source === 'the fix verifier' ?
            [[`undeclared-path: ${raw}`], [`undeclared-path: ${raw}`]]
          : [],
      });
      const effects = worldEffects(world);
      const {files, run, runAsync} = effects;

      // The world's refusals print a bare word; these print `raw` instead.
      effects.run = (command, args, options) => {
        const result = run(command, args, options);
        const isRefusedAdd = args.includes('add') && result.exitCode !== 0;

        // Exit 1 means no match, so a failure to search is any higher code.
        if (source === 'a failed git grep' && args.includes('grep')) {
          return fail(raw, 128);
        }

        return isRefusedAdd ? {...result, stderr: raw} : result;
      };

      effects.runAsync = async (command, args, options) => {
        const result = await runAsync(command, args, options);
        const isRefusedCommit =
          args.includes('commit') && result.exitCode !== 0;

        return isRefusedCommit ? {...result, stderr: raw} : result;
      };

      const fix = fixer(world, effects, {changes: ['wiki/a.md']});
      const {call} = scriptedCalls([
        () => ({
          structured: {
            findings: [
              {
                criterion: 'brief',
                file: 'wiki/a.md',
                fix: 'cut',
                line: 1,
                text: 'long',
              },
            ],
          },
        }),
        fix,
        // Only the verifier gets a second fixer attempt.
        ...(source === 'the fix verifier' ? [fix] : []),
      ]);
      files.set('/audit/approved.md', 'The wording a person approved.\n');
      const context = flowContext(effects, call, {
        approvedFile: '/audit/approved.md',
        isWordingAsked: true,
      });

      const parked = await runProseCheck(context, 'head-0', {
        runFix,
        runGate: noFix,
      }).then(
        () => undefined,
        (error: unknown) => (error as Error).message
      );

      // The raw output stays in the local event; the fix record holds the label.
      expect(context.state.fixes[0]?.outcome).toBe(`not committed: ${label}`);
      expect(files.get(`${context.auditFolder}/events.jsonl`)).toContain(raw);
      expect(parked).toBeUndefined();

      const notes = context.state.findings.flatMap((entry) => entry.notes);

      expect(notes).toEqual([
        `fix 1 failed: ${label}`,
        'prose check: recorded, its fix committed nothing',
      ]);

      const comment = renderComment({
        ...context.state,
        calls: [],
        head: 'a'.repeat(40),
        isSpecialistRequested: false,
        pricedCalls: [],
        reason: '',
        stoppingFindings: [],
        verdict: 'clean',
        wallSeconds: 1,
      });

      expect(comment).toContain(label);
      expect(comment).not.toContain('SECRET-OUTPUT');
      expect(comment).not.toContain('diverted-file');
    }
  );

  test('a clean answer makes one call and no fix', async () => {
    const {calls, context} = contextAt('head-2', {findings: []});

    await runProseCheck(context, 'head-1', noSteps);
    expect(calls).toEqual(['prose-check-head-1']);
    expect(context.state.leftovers).toEqual([]);
  });

  test.each([
    [
      'a merge base with no prompt',
      {findings: []},
      false,
      'has no prompt at the merge base; head-1..head-2 is unchecked',
      'the prose check has no prompt at the merge base; head-1..head-2 is unchecked',
    ],
    [
      'an answer that does not parse',
      'not json',
      true,
      'did not answer on head-1..head-2',
      'the prose check did not answer on head-1..head-2',
    ],
  ])(
    '%s is recorded as unchecked, never as finding nothing',
    async (_name, answer, hasPrompt, why, parksWith) => {
      const {context} = contextAt('head-2', answer, hasPrompt);
      const parked = await runProseCheck(context, 'head-1', noSteps).then(
        () => undefined,
        (error: unknown) => (error as Error).message
      );

      expect(parked).toBe(parksWith);
      expect(context.state.leftovers).toEqual([
        {
          class: 'audit-prose-unchecked',
          line: 0,
          path: '-',
          summary: `the prose check ${why}`,
        },
      ]);
    }
  );
});

// A tree at head-2 with the prompt and the lister present; `lister` answers the
// lister's run.
const withLister = (
  lister: ProcessResult
): {
  calls: string[];
  context: FlowContext;
  files: Map<string, string>;
  runs: RunCall[];
} => {
  const effects = fakeEffects({
    onRun: (call) => {
      if (call.command === 'node') return lister;

      return call.command === 'git' && call.args.includes('rev-parse') ?
          ok('head-2\n')
        : undefined;
    },
  });

  effects.files.set(PROMPT, 'Read `git diff {{RANGE}}`.');
  effects.files.set(LISTER, '');

  const calls: string[] = [];
  const context = flowContext(
    effects,
    async (spec) => {
      calls.push(spec.step);

      return {
        isOk: true,
        isRateLimited: false,
        result: '',
        structured: {findings: []},
      } as CallResult;
    },
    {isWordingAsked: true}
  );

  return {calls, context, files: effects.files, runs: effects.runs};
};

describe('the prose check neighbours', () => {
  const NEIGHBOURS =
    '{"neighbours": [{"file": "wiki/a.md"}], "truncated": false}\n';

  test('a lister that exits 0 with a cut-off answer parks', async () => {
    const {calls, context} = withLister(ok('{"neighbours": [{"fi'));

    await expect(runProseCheck(context, 'head-1', noSteps)).rejects.toThrow(
      'the prose neighbours lister did not answer with a list'
    );
    expect(calls).toEqual([]);
  });

  test('a lister that fails parks before the check runs', async () => {
    const {calls, context} = withLister(fail('cannot read', 3));

    await expect(runProseCheck(context, 'head-1', noSteps)).rejects.toThrow(
      'the prose neighbours lister failed (exit 3) on head-1..head-2'
    );
    expect(calls).toEqual([]);
  });

  test("the fixer gets the check's neighbours file", async () => {
    const effects = fakeEffects({
      onRun: (call) => {
        if (call.command === 'node') return ok(NEIGHBOURS);

        return call.command === 'git' && call.args.includes('rev-parse') ?
            ok('head-2\n')
          : undefined;
      },
    });

    effects.files.set(PROMPT, 'Read `git diff {{RANGE}}`.');
    effects.files.set(LISTER, '');

    const context = flowContext(
      effects,
      async () =>
        ({
          isOk: true,
          isRateLimited: false,
          result: '',
          structured: {
            findings: [
              {
                criterion: 'consistent',
                file: 'a.ts',
                fix: 'cut',
                line: 1,
                text: 'stale',
              },
            ],
          },
        }) as CallResult,
      {isWordingAsked: true}
    );
    const received: unknown[] = [];

    await runProseCheck(context, 'head-1', {
      runFix: async (fixContext) => {
        received.push(effects.files.get(fixContext.neighboursFile ?? ''));

        return {after: 'c0', before: 'c0', heldOut: [], isCommitted: false};
      },
      runGate: noFix,
    });
    expect(received).toEqual([NEIGHBOURS]);
  });

  test.each([
    [
      'a truncated list',
      '{"neighbours": [], "truncated": true}\n',
      'audit-prose-neighbours-truncated',
      [] as string[],
    ],
    ['no lister', NEIGHBOURS, 'audit-prose-neighbours-missing', [LISTER]],
  ])(
    '%s is recorded as a leftover',
    async (_name, answer, leftover, absent) => {
      const {context, files} = withLister(ok(answer));

      for (const file of absent) files.delete(file);

      await runProseCheck(context, 'head-1', noSteps);
      expect(context.state.leftovers.map((entry) => entry.class)).toEqual([
        leftover,
      ]);
    }
  );

  test('the lister runs as a long step, which an interrupt can stop', async () => {
    const {context, runs} = withLister(ok(NEIGHBOURS));

    await runProseCheck(context, 'head-1', noSteps);
    expect(
      runs
        .filter((call) => call.command === 'node')
        .map((call) => call.isAsync === true)
    ).toEqual([true]);
  });

  test("the check reads the lister's answer", async () => {
    const {calls, context, files} = withLister(ok(NEIGHBOURS));

    await runProseCheck(context, 'head-1', noSteps);
    expect(calls).toEqual(['prose-check-head-1']);
    expect(
      [...files].filter(([file]) => file.endsWith('-neighbours.json'))
    ).toEqual([[expect.any(String), NEIGHBOURS]]);
  });
});
