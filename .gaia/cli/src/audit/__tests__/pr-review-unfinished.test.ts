/** A PR review cut off before its report is whole: tried once more from that report, and never read as "found nothing". */
import {describe, expect, test} from 'vitest';
import type {CallResult, CallSpec} from '../model.js';
import {runPrReview} from '../pr-review.js';
import {runReviewPair} from '../review-pair.js';
import type {FlowContext} from '../state.js';
import {callResult} from './challenge-fixtures.js';
import {fail} from './fake-effects.js';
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

describe('a PR review cut off before its report is whole', () => {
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
    expect(prompts[1]).toContain('ran out of its time limit or went silent');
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
      'a second call cut off before it took the first one’s findings over',
      [
        {
          report: [unfinished(), found('early'), found('both')],
          result: KILLED,
        },
        {report: [unfinished(), found('both'), found('new')], result: KILLED},
      ],
      'the PR review ran out of time',
      ['both', 'new', 'early'],
    ],
    [
      'a second call cut off, its finding with no summary unlike the first one’s',
      [
        {
          report: [unfinished(), {...found(''), failure_scenario: 'one'}],
          result: KILLED,
        },
        {
          report: [unfinished(), {...found(''), failure_scenario: 'two'}],
          result: KILLED,
        },
      ],
      'the PR review ran out of time',
      ['two', 'one'],
    ],
    [
      'a second call cut off, its finding stating nothing at the first one’s place',
      [
        {
          report: [
            unfinished(),
            {...found(''), failure_scenario: '', severity: 'Critical'},
          ],
          result: KILLED,
        },
        {
          report: [
            unfinished(),
            {...found(''), failure_scenario: '', severity: 'Minor'},
          ],
          result: KILLED,
        },
      ],
      'the PR review ran out of time',
      ['', ''],
    ],
    [
      'a second call that dropped a finding, finished its report and ran on',
      [
        {report: [unfinished(), found('wrong')], result: KILLED},
        {report: [found('later')], result: KILLED},
      ],
      'the PR review ran out of time',
      ['later'],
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

  test.each<[string, object[], string[]]>([
    [
      'finishes the report',
      [found('early'), found('later')],
      ['early', 'later'],
    ],
    ['only just starts its report', [unfinished()], ['early']],
  ])(
    'a second try after a rate limit goes on from the first one’s report, and %s',
    async (_title, report, kept) => {
      const {context, effects, prompts} = setup([
        {
          report: [unfinished('src/a.ts'), found('early')],
          result: {isOk: false},
        },
        {report},
      ]);
      const {call, state} = context;
      const output = `${SCRATCH}/pr-review.json`;
      let isOutputLeft = true;

      context.call = async (spec) => {
        const {prepareRetry, ...rest} = spec;

        await call(spec);

        const prompt = prepareRetry?.() ?? '';

        isOutputLeft = effects.files.has(output);

        return {...(await call({...rest, prompt})), isRetried: true};
      };

      await runPrReview(context).catch(() => {});

      expect(isOutputLeft).toBe(false);
      expect(prompts).toHaveLength(2);
      expect(prompts[1]).toContain(`${SCRATCH}/pr-review-first.json`);
      expect(prompts[1]).toContain('src/a.ts');
      expect(summaries(context)).toEqual(kept);
      expect(state.hasPrReviewRun).toBe(
        kept.includes('later') ? true : undefined
      );
    }
  );

  test('an entry that says the report is finished is no finding, but a finding with the same key is', async () => {
    const {context} = setup([
      {
        report: [
          {read: ['src/a.ts'], unfinished: false},
          {...found('early'), unfinished: false},
        ],
      },
    ]);

    await runPrReview(context);

    expect(summaries(context)).toEqual(['early']);
    expect(context.state.hasPrReviewRun).toBe(true);
  });

  test('a report left by a call that failed is not a finished review', async () => {
    const {context, prompts} = setup([
      {report: [], result: {isOk: false}},
      {report: [found('later')]},
    ]);

    await runPrReview(context);

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('ended before it finished');
    expect(summaries(context)).toEqual(['later']);
  });

  test.each<[string, (context: FlowContext) => Promise<unknown>]>([
    ['alone', runPrReview],
    [
      'beside the first review',
      async (context) =>
        runReviewPair(
          context,
          {label: 'Review', step: 'review'},
          'base...HEAD'
        ),
    ],
  ])(
    'keeps the first report when the second call %s changes the tree',
    async (_title, start) => {
      const {context, effects, prompts} = setup([
        {report: [unfinished(), found('early')], result: KILLED},
        {},
      ]);
      const {run} = effects;

      effects.run = (command, args, options) =>
        args.includes('compare') && prompts.length === 2 ?
          fail()
        : run(command, args, options);

      await expect(start(context)).rejects.toThrow(
        'the PR reviewer changed the tree'
      );
      expect(summaries(context)).toEqual(['early']);
      expect(context.state.hasPrReviewRun).toBeUndefined();
    }
  );

  test('keeps the first report when the second call is refused by a rate limit', async () => {
    const {context} = setup([
      {report: [unfinished(), found('early')], result: KILLED},
      {result: {isOk: false, isRateLimited: true}},
    ]);

    await expect(runPrReview(context)).rejects.toMatchObject({
      verdict: 'interrupted',
    });
    expect(summaries(context)).toEqual(['early']);
    expect(context.state.hasPrReviewRun).toBeUndefined();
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
