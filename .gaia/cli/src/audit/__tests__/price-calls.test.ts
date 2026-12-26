import {describe, expect, onTestFinished, test} from 'vitest';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {resolveRepoRootFromImportMeta} from '../../util/repo-root-fixture.js';
import {realEffects} from '../effects.js';
import {priceCalls} from '../price-calls.js';
import type {ModelCallRecord, TokenBuckets} from '../state.js';
import {fail, fakeEffects} from './fake-effects.js';
import {contextFor} from './publish-world.js';

const REPO_ROOT = resolveRepoRootFromImportMeta(import.meta.url);

const MILLION = 1_000_000;

// No table prices it.
const UNPRICED = 'claude-unlisted-1';

const freshInput = (count: number): TokenBuckets => ({
  cache_read: 0,
  cache_write_1h: 0,
  cache_write_5m: 0,
  fresh_input: count,
  output: 0,
});

const callOf = (
  cliCostUsd: number,
  tokensByModel: Record<string, number>
): ModelCallRecord => ({
  cliCostUsd,
  exitCode: 0,
  kind: 'review',
  label: 'Review',
  model: 'opus',
  sessionId: 's',
  step: 'review-1',
  usageByModel: Object.fromEntries(
    Object.entries(tokensByModel).map(([model, count]) => [
      model,
      freshInput(count),
    ])
  ),
  wallSeconds: 1,
});

const callWriting = (written: Partial<TokenBuckets>): ModelCallRecord => ({
  ...callOf(0, {}),
  usageByModel: {'claude-opus-5-5': {...freshInput(0), ...written}},
});

// Runs the real pricing library against the shipped rate table.
const shippedPricing = () =>
  fakeEffects({
    onRun: ({args, command, options}) =>
      realEffects.run(command, args, options),
  });

const price = (
  effects: ReturnType<typeof fakeEffects>,
  calls: readonly ModelCallRecord[],
  machineryRoot = REPO_ROOT
) =>
  priceCalls(
    {...contextFor(effects), machineryRoot, root: REPO_ROOT},
    calls,
    '2026-12-08'
  );

describe('priceCalls', () => {
  test.each([
    {
      call: callOf(3, {
        'claude-haiku-4-5': 2 * MILLION,
        'claude-opus-5-5': MILLION,
      }),
      expected: {costUsd: 6, model: 'claude-opus-5-5'},
      name: 'every model priced: the ledger figure, named by the costliest model',
    },
    {
      call: callOf(3, {[UNPRICED]: MILLION}),
      expected: {costUsd: 3, model: UNPRICED},
      name: 'an unpriced model: the CLI figure',
    },
    {
      call: callOf(9, {'claude-opus-5-5': MILLION, [UNPRICED]: 2 * MILLION}),
      expected: {costUsd: 9, model: UNPRICED},
      name: 'an unpriced model beside a priced one: the CLI figure, named by the most tokens',
    },
    {
      call: callOf(0, {'claude-opus-5-5': MILLION, [UNPRICED]: 2 * MILLION}),
      expected: {costUsd: 4, isMinimum: true, model: UNPRICED},
      name: 'an unpriced model and no CLI figure: the priced part, as a minimum',
    },
    {
      call: callOf(3, {'claude-haiku-5-5': 100_000}),
      expected: {costUsd: 0.01, model: 'claude-haiku-5-5'},
      name: 'a total no request can pass the price limit in: the ledger figure',
    },
    {
      call: callOf(3, {'claude-haiku-5-5': 100_001}),
      expected: {costUsd: 3, model: 'claude-haiku-5-5'},
      name: 'a total past the price limit, which one request may have passed: the CLI figure',
    },
    {
      call: callOf(0, {'claude-haiku-5-5': 200_000}),
      expected: {costUsd: 0.02, isMinimum: true, model: 'claude-haiku-5-5'},
      name: 'a total past the price limit and no CLI figure: the short-prompt price, as a minimum',
    },
    {
      call: callOf(3, {'us.anthropic.claude-opus-5-5': MILLION}),
      expected: {costUsd: 3, model: 'us.anthropic.claude-opus-5-5'},
      name: 'a model id without the claude- prefix: the CLI figure',
    },
    {
      call: callOf(3, {}),
      expected: {costUsd: 3, model: 'opus'},
      name: 'no usage reported: the CLI figure',
    },
    {
      call: callOf(0, {}),
      expected: {costUsd: 0, isMinimum: true, model: 'opus'},
      name: 'no usage reported and no CLI figure: a minimum',
    },
  ])('$name', ({call, expected}) => {
    // A priced call on each side shows one call's rows never reach another's.
    const neighbour = callOf(1, {'claude-opus-5-5': MILLION});
    const priced = {costUsd: 4, model: 'claude-opus-5-5'};

    expect(price(shippedPricing(), [neighbour, call, neighbour])).toEqual([
      priced,
      expected,
      priced,
    ]);
  });

  test('a 5-minute cache write costs less than a 1-hour one', () => {
    expect(
      price(shippedPricing(), [
        callWriting({cache_write_5m: MILLION}),
        callWriting({cache_write_1h: MILLION}),
      ]).map(({costUsd}) => costUsd)
    ).toEqual([5, 8]);
  });

  test('a pricing library older than prompt-size prices still prices the call', () => {
    const machineryRoot = mkdtempSync(path.join(tmpdir(), 'gaia-price-calls-'));

    onTestFinished(() => rmSync(machineryRoot, {force: true, recursive: true}));
    mkdirSync(path.join(machineryRoot, '.gaia/scripts'), {recursive: true});
    writeFileSync(
      path.join(machineryRoot, '.gaia/scripts/token-pricing-lib.sh'),
      `gaia_rates_load() { GAIA_RATES_JSON='{}'; }
GAIA_PRICING_JQ_DEFS='def priced_row($row): {dollars: 7, missing_anchor: false, unpriced: []};'
`
    );

    expect(
      price(
        shippedPricing(),
        [callOf(3, {'claude-opus-5-5': MILLION})],
        machineryRoot
      )
    ).toEqual([{costUsd: 7, model: 'claude-opus-5-5'}]);
  });

  test('when pricing fails the CLI figure stands and the most tokens name the model', () => {
    const effects = fakeEffects({onRun: () => fail('no rates')});
    const call = callOf(3, {'claude-haiku-4-5': 900, 'claude-opus-5-5': 100});

    expect(price(effects, [call])).toEqual([
      {costUsd: 3, model: 'claude-haiku-4-5'},
    ]);
  });

  test('when pricing fails and the CLI gave no figure the call is a minimum', () => {
    const effects = fakeEffects({onRun: () => fail('no rates')});

    expect(price(effects, [callOf(0, {'claude-opus-5-5': 100})])).toEqual([
      {costUsd: 0, isMinimum: true, model: 'claude-opus-5-5'},
    ]);
  });

  test('pricing runs under a deadline, so a stall cannot hang publish', () => {
    const effects = shippedPricing();

    price(effects, [callOf(3, {'claude-opus-5-5': MILLION})]);

    expect(effects.runs.map((run) => run.args[2])).toEqual(['bounded-run']);
    expect(Number(effects.runs[0]?.args[3])).toBeGreaterThan(0);
  });
});
