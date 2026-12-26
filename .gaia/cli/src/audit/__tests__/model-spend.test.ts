import {expect, onTestFinished, test, vi} from 'vitest';
import type {CallSpec} from '../model.js';
import {callModel} from '../model.js';
import type {ModelCallRecord} from '../state.js';
import {fakeEffects, modelContext} from './fake-effects.js';

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-6';

// One model's totals, as the CLI prints them.
const totals = (inputTokens: number, outputTokens: number) => ({
  cacheCreationEphemeral1hInputTokens: 0,
  cacheCreationEphemeral5mInputTokens: inputTokens * 2,
  cacheCreationInputTokens: inputTokens * 2,
  cacheReadInputTokens: inputTokens * 3,
  inputTokens,
  outputTokens,
});

const buckets = (inputTokens: number, outputTokens: number) => ({
  cache_read: inputTokens * 3,
  cache_write_1h: 0,
  cache_write_5m: inputTokens * 2,
  fresh_input: inputTokens,
  output: outputTokens,
});

const printed = (
  session: string,
  cost: number,
  modelUsage: Record<string, ReturnType<typeof totals>>
) => ({modelUsage, result: 'done', session_id: session, total_cost_usd: cost});

const spec = (resume?: string): CallSpec => ({
  deadlineSeconds: 900,
  kind: 'fixer',
  label: 'Fix',
  prompt: 'fix',
  resume,
  shape: 'agentWrite',
  step: 'fixer-1',
});

// The records of one run's calls, each child printing its `output`; none when
// it was killed first.
const recordsOf = async (
  calls: readonly {output?: object; resume?: string}[]
): Promise<ModelCallRecord[]> => {
  const outputs = calls.map(({output}) => output);
  const context = modelContext(
    fakeEffects({
      onSpawn: ({stdoutFile}, effects) => {
        const output = outputs.shift();

        effects.files.set(
          stdoutFile,
          output === undefined ? '' : JSON.stringify(output)
        );

        return {exited: Promise.resolve({code: 0, signal: null}), pid: 900};
      },
    })
  );
  const records: ModelCallRecord[] = [];

  for (const {resume} of calls) {
    const {record} = await callModel(context, spec(resume));

    records.push(record);
  }

  return records;
};

test('a resumed call records only what it added to its session, whatever ran in between', async () => {
  const records = await recordsOf([
    {output: printed('s-1', 0.5, {[HAIKU]: totals(100, 10)})},
    {output: printed('s-2', 4, {[HAIKU]: totals(900, 90)})},
    {
      output: printed('s-1', 0.75, {
        [HAIKU]: totals(150, 14),
        [SONNET]: totals(7, 1),
      }),
      resume: 's-1',
    },
    {
      output: printed('s-1', 1.75, {
        [HAIKU]: totals(350, 24),
        [SONNET]: totals(7, 1),
      }),
      resume: 's-1',
    },
  ]);

  expect(records.map(({cliCostUsd}) => cliCostUsd)).toEqual([0.5, 4, 0.25, 1]);
  expect(records.map(({usageByModel}) => usageByModel)).toEqual([
    {[HAIKU]: buckets(100, 10)},
    {[HAIKU]: buckets(900, 90)},
    {[HAIKU]: buckets(50, 4), [SONNET]: buckets(7, 1)},
    {[HAIKU]: buckets(200, 10), [SONNET]: buckets(0, 0)},
  ]);
});

test('the spend of a call killed before it reported any arrives once, with the next call of its session', async () => {
  const records = await recordsOf([
    {output: printed('s-1', 0.5, {[HAIKU]: totals(100, 10)})},
    {resume: 's-1'},
    {
      output: printed('s-1', 1.5, {[HAIKU]: totals(300, 30)}),
      resume: 's-1',
    },
  ]);

  expect(records.map(({cliCostUsd}) => cliCostUsd)).toEqual([0.5, 0, 1]);
  expect(records[2]?.usageByModel).toEqual({[HAIKU]: buckets(200, 20)});
});

test('a resumed call that reports less than its session did keeps its own figures', async () => {
  const records = await recordsOf([
    {output: printed('s-1', 0.5, {[HAIKU]: totals(100, 10)})},
    {
      output: printed('s-1', 0.25, {[HAIKU]: totals(40, 4)}),
      resume: 's-1',
    },
  ]);

  expect(records[1]).toMatchObject({
    cliCostUsd: 0.25,
    usageByModel: {[HAIKU]: buckets(40, 4)},
  });
});

test('a child asks for the 5-minute prompt cache, whatever lifetime the environment names', async () => {
  vi.stubEnv('CLAUDE_CODE_PROMPT_CACHE_TTL', '1h');
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });

  const effects = fakeEffects();

  await callModel(modelContext(effects), spec());

  expect(effects.spawned[0]?.env.CLAUDE_CODE_PROMPT_CACHE_TTL).toBe('5m');
});
