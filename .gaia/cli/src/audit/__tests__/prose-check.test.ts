import {describe, expect, test} from 'vitest';
import type {ProcessResult} from '../../util/run-process.js';
import type {CallResult} from '../model.js';
import {runProseCheck} from '../prose-check.js';
import type {FlowContext} from '../state.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {flowContext} from './fix-world.js';

const PROMPT = '/machinery/.gaia/audit/prompts/prose-check.md';

const noFix = async (): Promise<never> => {
  throw new Error('no fix is expected');
};

const noSteps = {runFix: noFix, runGate: noFix};

// A tree whose HEAD is `head`, with the prompt present unless told otherwise.
const contextAt = (
  head: string,
  answer: unknown,
  hasPrompt = true
): {calls: string[]; context: FlowContext} => {
  const effects = fakeEffects({
    onRun: (call) =>
      call.command === 'git' && call.args.includes('rev-parse') ?
        ok(`${head}\n`)
      : undefined,
  });

  if (hasPrompt) effects.files.set(PROMPT, 'Read `git diff {{RANGE}}`.');

  const calls: string[] = [];
  const context = flowContext(effects, async (spec) => {
    calls.push(spec.step);

    return {
      isOk: true,
      isRateLimited: false,
      result: '',
      structured: answer,
    } as CallResult;
  });

  return {calls, context};
};

describe('runProseCheck', () => {
  test('a run that committed nothing makes no call', async () => {
    const {calls, context} = contextAt('head-1', {findings: []});

    await runProseCheck(context, 'head-1', noSteps);
    expect(calls).toEqual([]);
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
    ).rejects.toThrow('final gate: e2e');
    expect(tiers).toEqual(['final']);
  });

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
    ],
    [
      'an answer that does not parse',
      'not json',
      true,
      'did not answer on head-1..head-2',
    ],
  ])(
    '%s is recorded as unchecked, never as finding nothing',
    async (_name, answer, hasPrompt, why) => {
      const {context} = contextAt('head-2', answer, hasPrompt);

      await runProseCheck(context, 'head-1', noSteps);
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

describe('the prose check neighbours', () => {
  const LISTER = '/machinery/.gaia/scripts/prose-neighbours.mjs';
  const NEIGHBOURS = '{"neighbours": [{"file": "wiki/a.md"}]}\n';

  // A tree at head-2 with the prompt and the lister present; `lister` answers
  // the lister's run.
  const withLister = (
    lister: ProcessResult
  ): {calls: string[]; context: FlowContext; files: Map<string, string>} => {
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
    const context = flowContext(effects, async (spec) => {
      calls.push(spec.step);

      return {
        isOk: true,
        isRateLimited: false,
        result: '',
        structured: {findings: []},
      } as CallResult;
    });

    return {calls, context, files: effects.files};
  };

  test('a lister that fails parks before the check runs', async () => {
    const {calls, context} = withLister(fail('cannot read', 3));

    await expect(runProseCheck(context, 'head-1', noSteps)).rejects.toThrow(
      'the prose neighbours lister failed (exit 3) on head-1..head-2'
    );
    expect(calls).toEqual([]);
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
