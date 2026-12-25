/** A PR review cut off before its report is whole: tried once more from that report, and never read as "found nothing". */
import {describe, expect, test} from 'vitest';
import type {CallResult, CallSpec} from '../model.js';
import {runPrReview} from '../pr-review.js';
import {runReviewPair} from '../review-pair.js';
import type {FlowContext} from '../state.js';
import {callResult} from './challenge-fixtures.js';
import type {FakeEffects} from './fake-effects.js';
import {flowContext, newWorld, SCRATCH, worldEffects} from './fix-world.js';

type Attempt = {report?: object[]; result?: Partial<CallResult>};

const KILLED = {isOk: false, isTimedOut: true};

const found = (summary: string): object => ({
  failure_scenario: 'a null reaches it',
  file: 'src/a.ts',
  line: 3,
  severity: 'Major',
  summary,
});

const unfinished = (...read: string[]): object => ({read, unfinished: true});

const setup = (
  attempts: Attempt[]
): {
  context: FlowContext;
  effects: FakeEffects;
  prompts: string[];
} => {
  const effects = worldEffects(newWorld());
  const output = `${SCRATCH}/pr-review.json`;
  const {files, run} = effects;
  const prompts: string[] = [];

  effects.run = (command, args, options) => {
    if (command === 'rm' && args.includes(output)) files.delete(output);

    return run(command, args, options);
  };

  const call = async ({
    kind,
    prompt,
  }: Omit<CallSpec, 'deadlineSeconds'>): Promise<CallResult> => {
    if (kind === 'review') return callResult({result: '[]'});

    prompts.push(prompt);

    const {report, result} = attempts.shift() ?? {};

    if (report !== undefined) files.set(output, JSON.stringify(report));

    return callResult(result ?? {});
  };

  return {context: flowContext(effects, call), effects, prompts};
};

const summaries = ({state}: FlowContext): string[] =>
  state.findings.map(({summary}) => summary);

describe('a PR review stopped at its time limit', () => {
  test('is tried once more from its report, told what the first call had read', async () => {
    const {context, effects, prompts} = setup([
      {
        report: [unfinished('src/a.ts', 'src/b.ts'), found('early')],
        result: KILLED,
      },
      {report: [found('early'), found('later')]},
    ]);

    await runPrReview(context);

    const kept = `${SCRATCH}/pr-review-first.json`;

    expect(prompts[0]).toContain('Time limit: 900 seconds');
    expect(prompts[0]).not.toContain('earlier call');
    expect(prompts[1]).toContain('was stopped before it finished');
    expect(prompts[1]).toContain(kept);
    expect(prompts[1]).toContain('src/a.ts, src/b.ts');
    expect(effects.files.get(kept)).toContain('early');
    expect(summaries(context)).toEqual(['early', 'later']);
    expect(context.state.hasPrReviewRun).toBe(true);
  });

  test.each<[string, Attempt[], string, string[]]>([
    [
      'an empty report each time',
      [
        {report: [unfinished()], result: KILLED},
        {report: [unfinished()], result: KILLED},
      ],
      'the PR review ran out of time',
      [],
    ],
    [
      'a second call that only just started its report',
      [
        {report: [unfinished(), found('early')], result: KILLED},
        {report: [unfinished()], result: KILLED},
      ],
      'the PR review ran out of time',
      ['early'],
    ],
    [
      'a second call that ends with its report still marked unfinished',
      [
        {report: [unfinished()], result: KILLED},
        {report: [unfinished(), found('partial')]},
      ],
      'the PR reviewer did not finish its report',
      ['partial'],
    ],
    [
      'a second call that writes nothing, whatever the first one left',
      [{report: [found('early')], result: KILLED}, {}],
      'the PR reviewer left no findings array after a retry',
      ['early'],
    ],
  ])(
    'parks on %s, keeping what was reported',
    async (_title, attempts, message, kept) => {
      const {context, prompts} = setup(attempts);

      await expect(runPrReview(context)).rejects.toMatchObject({
        message,
        verdict: 'parked',
      });
      expect(prompts).toHaveLength(2);
      expect(summaries(context)).toEqual(kept);
      expect(context.state.hasPrReviewRun).toBeUndefined();
      expect(context.state.prReviewedHead).toBeUndefined();
    }
  );

  test("a second try after a rate limit starts without the first one's report", async () => {
    const {context, effects} = setup([
      {report: [found('early')], result: {isOk: false}},
    ]);
    const {call} = context;

    context.call = async (spec) => {
      const result = await call(spec);

      spec.prepareRetry?.();

      return {...result, isRetried: true};
    };

    await expect(runPrReview(context)).rejects.toMatchObject({
      message: 'the PR reviewer left no findings array after a retry',
    });
    expect(effects.files.has(`${SCRATCH}/pr-review.json`)).toBe(false);
  });

  test('stops an audit whose first review beside it succeeded', async () => {
    const {context} = setup([
      {report: [unfinished()], result: KILLED},
      {report: [unfinished(), found('partial')], result: KILLED},
    ]);

    await expect(
      runReviewPair(context, {label: 'Review', step: 'review'}, 'base...HEAD')
    ).rejects.toThrow('the PR review ran out of time');
    expect(summaries(context)).toEqual(['partial']);
    expect(context.state.reviewedHead).toBe(context.preAuditHead);
    expect(context.state.hasPrReviewRun).toBeUndefined();
  });
});
