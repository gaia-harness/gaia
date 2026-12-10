/** What each model call of a run cost, as the usage ledger prices it. */
import path from 'node:path';
import {runBounded} from './gate.js';
import type {PublishContext} from './publish.js';
import type {ModelCallRecord, TokenBuckets} from './state.js';
import {parseJson} from './step-helpers.js';

// One jq pass over the run's calls; a stall would hang publish before any
// verdict is posted.
const PRICING_TIMEOUT_SECONDS = 60;

/** One call's ledger-priced dollars and the model that carried most of them. */
export type PricedCall = {costUsd: number; model: string};

const tokenTotal = (buckets: TokenBuckets): number =>
  Object.values(buckets).reduce((sum, count) => sum + count, 0);

// Priced dollars per model, or token totals when pricing failed: either way
// the largest names the call's model.
const largestModel = (
  call: ModelCallRecord,
  weights: readonly (readonly [string, number])[]
): string =>
  weights.reduce<readonly [string, number] | undefined>(
    (best, entry) => (best === undefined || entry[1] > best[1] ? entry : best),
    undefined
  )?.[0] ?? call.model;

/**
 * Ledger-priced dollars per call (`token-pricing-lib.sh`), in call order,
 * each with its costliest model. Each model of a call is priced on its own
 * row so the costliest is known; when pricing fails, the CLI's own figure
 * stands and the model with the most tokens is named.
 */
export const priceCalls = (
  context: Pick<
    PublishContext,
    'effects' | 'machineryRoot' | 'mainRoot' | 'root'
  >,
  calls: readonly ModelCallRecord[],
  date: string
): PricedCall[] => {
  const {effects, machineryRoot, mainRoot, root} = context;
  const perModel = calls.map((call) => Object.entries(call.usageByModel));
  const rows = perModel.flatMap((entries) =>
    entries.map(([model, buckets]) => ({
      by_model: {[model]: buckets},
      ts: date,
    }))
  );
  const priced = runBounded({effects, root}, PRICING_TIMEOUT_SECONDS, {
    argv: [
      'bash',
      '-c',
      '. "$1" && gaia_rates_load "$2" && jq -c --argjson rates "$GAIA_RATES_JSON" "$GAIA_PRICING_JQ_DEFS [.[] | priced_row(.) | .dollars]"',
      'price-calls',
      path.join(machineryRoot, '.gaia/scripts/token-pricing-lib.sh'),
      mainRoot,
    ],
    input: JSON.stringify(rows),
  });
  const dollars = parseJson(priced.stdout);

  if (!Array.isArray(dollars) || dollars.length !== rows.length) {
    return calls.map((call, index) => ({
      costUsd: call.cliCostUsd,
      model: largestModel(
        call,
        (perModel[index] ?? []).map(([model, buckets]) => [
          model,
          tokenTotal(buckets),
        ])
      ),
    }));
  }

  let next = 0;

  return calls.map((call, index) => {
    const weights = (perModel[index] ?? []).map(([model]) => {
      const cost = Number(dollars[next]);

      next += 1;

      return [model, Number.isFinite(cost) ? cost : 0] as const;
    });

    return {
      costUsd: weights.reduce((sum, [, cost]) => sum + cost, 0),
      model: largestModel(call, weights),
    };
  });
};
