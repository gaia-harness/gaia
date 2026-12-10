import {beforeEach, describe, expect, test, vi} from 'vitest';
import type {CallResult, CallSpec} from '../model.js';
import {AuditStop} from '../model.js';
import {runPrReview} from '../pr-review.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

const addFindings = vi.hoisted(() => vi.fn());

vi.mock('../review.js', () => ({addFindings}));

const MACHINERY = '/machinery';
const TEMP = '/scratch/pr-review-x';

const callResult = (): CallResult => ({
  isOk: true,
  isRateLimited: false,
  record: {} as CallResult['record'],
  result: '',
  structured: undefined,
});

type Setup = {
  calls: Omit<CallSpec, 'deadlineSeconds'>[];
  context: FlowContext;
  effects: FakeEffects;
};

const setup = (options: {
  bundleExit?: number;
  guardCompare?: number;
  outputs?: (string | undefined)[];
}): Setup => {
  const effects = fakeEffects({
    onRun: (call: RunCall) => {
      if (call.command === 'mktemp') return ok(`${TEMP}\n`);

      if (call.args[0]?.endsWith('pr-review-bundle.sh')) {
        return (options.bundleExit ?? 0) === 0 ?
            ok(TEMP)
          : fail('no bundle', options.bundleExit);
      }

      if (
        call.args[0]?.endsWith('pr-review-guard.sh') &&
        call.args[1] === 'compare'
      ) {
        return (options.guardCompare ?? 0) === 0 ?
            ok()
          : {exitCode: 1, stderr: '', stdout: 'tree moved\n'};
      }

      return ok();
    },
  });
  const calls: Setup['calls'] = [];
  const outputs = [...(options.outputs ?? ['[]'])];

  effects.files.set('/brief.md', 'the brief');
  effects.files.set(
    `${MACHINERY}/.gaia/audit/prompts/pr-review.md`,
    'Bundle: {{BUNDLE}}\nOutput: {{OUTPUT}}\n'
  );

  const context: FlowContext = {
    auditFolder: '/audit',
    base: 'base',
    briefFile: '/brief.md',
    call: async (spec) => {
      calls.push(spec);

      const output = outputs.shift();

      if (output === undefined) effects.files.delete(`${TEMP}/pr-review.json`);
      else effects.files.set(`${TEMP}/pr-review.json`, output);

      return callResult();
    },
    effects,
    hasRequirements: true,
    isMaintainerRepo: true,
    isUnattendedAutonomy: false,
    machineryRoot: MACHINERY,
    mainRoot: '/main',
    pr: 7,
    preAuditHead: 'a'.repeat(40),
    root: '/tree',
    runFolder: '/run',
    state: emptyAuditState(),
  };

  return {calls, context, effects};
};

beforeEach(() => {
  addFindings.mockReset();
  addFindings.mockImplementation((_context, _source, raw: unknown[]) =>
    raw.map((entry, index) => ({entry, id: `pr-review#${index + 1}`}))
  );
});

describe('runPrReview', () => {
  test('reads the findings array the reviewer wrote', async () => {
    const {calls, context} = setup({outputs: ['[{"file":"a.ts"}]']});
    const findings = await runPrReview(context);

    expect(findings).toHaveLength(1);
    expect(addFindings).toHaveBeenCalledWith(context, 'pr-review', [
      {file: 'a.ts'},
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      agent: 'pr-reviewer',
      kind: 'pr-review',
      shape: 'agentWrite',
    });
    expect(calls[0]?.prompt).toBe(
      `Bundle: ${TEMP}/bundle\nOutput: ${TEMP}/pr-review.json\n`
    );
  });

  test('replaces the bundle spec with the brief', async () => {
    const {context, effects} = setup({});

    await runPrReview(context);

    expect(effects.files.get(`${TEMP}/bundle/spec.md`)).toBe('the brief');
  });

  test('a narrowed bundle lists the paths changed since the record, fix commits included', async () => {
    const {context, effects} = setup({});
    context.effects = {
      ...effects,
      run: (command, args, options) =>
        args.includes('--name-only') ?
          ok('src/a.ts\0src/b.ts\0')
        : effects.run(command, args, options),
    };
    context.state.tier = {
      prReviewSince: {
        ancestor: 'a'.repeat(40),
        paths: ['src/a.ts'],
        priorFindings: [],
      },
      reason: 'escalated',
      tier: 'full',
    };

    await runPrReview(context);

    expect(effects.files.get(`${TEMP}/bundle/changed-files.txt`)).toBe(
      'src/a.ts\nsrc/b.ts\n'
    );
  });

  test('a delta narrows from the head the last PR review read, not the newer ancestor', async () => {
    const {context, effects} = setup({});
    const diffed: string[][] = [];
    context.effects = {
      ...effects,
      run: (command, args, options) => {
        if (args.includes('--name-only')) {
          diffed.push([...args]);

          return ok('src/a.ts\0');
        }

        return effects.run(command, args, options);
      },
    };
    context.state.tier = {
      ancestor: 'b'.repeat(40),
      isPrReviewed: true,
      isSpecialistSeed: true,
      paths: ['src/a.ts'],
      priorFindings: [],
      prReviewedHead: 'a'.repeat(40),
      reason: 'changes since bbbbbbbbb',
      tier: 'delta',
    };

    await runPrReview(context);

    expect(diffed.flat()).toContain(`${'a'.repeat(40)}..HEAD`);
  });

  test('an unreadable head keeps the findings and claims no PR review coverage', async () => {
    const {context, effects} = setup({outputs: ['[{"file":"a.ts"}]']});
    context.effects = {
      ...effects,
      run: (command, args, options) =>
        args.includes('rev-parse') ?
          fail('bad head')
        : effects.run(command, args, options),
    };

    await expect(runPrReview(context)).resolves.toHaveLength(1);
    expect(context.state.isPrReviewed).toBeUndefined();
    expect(context.state.prReviewedHead).toBeUndefined();
  });

  test('retries once when no array was written, then reads it', async () => {
    const {calls, context} = setup({outputs: [undefined, '[]']});

    await runPrReview(context);

    expect(calls).toHaveLength(2);
  });

  test('parks when no array is written twice', async () => {
    const {calls, context} = setup({outputs: [undefined, 'not json']});

    await expect(runPrReview(context)).rejects.toMatchObject({
      verdict: 'parked',
    });
    expect(calls).toHaveLength(2);
  });

  test('parks when the bundle fails', async () => {
    const {calls, context} = setup({bundleExit: 2});

    await expect(runPrReview(context)).rejects.toBeInstanceOf(AuditStop);
    expect(calls).toHaveLength(0);
  });

  test('parks when the tree moved during the review', async () => {
    const {context} = setup({guardCompare: 1});

    await expect(runPrReview(context)).rejects.toThrow(/changed the tree/);
  });
});
