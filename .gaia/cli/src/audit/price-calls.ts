/** What each model call of a run cost. */
import {z} from 'zod';
import path from 'node:path';
import {runBounded} from './gate.js';
import type {PublishContext} from './publish.js';
import type {ModelCallRecord, TokenBuckets} from './state.js';
import {parseJson} from './step-helpers.js';

// One jq pass over the run's calls; a stall would hang publish before any
// verdict is posted.
const PRICING_TIMEOUT_SECONDS = 60;

/** What one call cost and the model that carried most of it. */
export type PricedCall = {
  costUsd: number;
  /** The call could not be fully priced and the CLI gave no figure, so `costUsd` is a minimum. */
  isMinimum?: true;
  model: string;
};

// What `priced_row` answers for one model's row. The library comes from the
// audit's machinery copy, which can be older than this CLI and lack
// `split_unknown`, so the jq program below fills it in.
const pricedRowsSchema = z.array(
  z.object({
    dollars: z.number(),
    split_unknown: z.array(z.string()),
    unpriced: z.array(z.string()),
  })
);

const tokenTotal = (buckets: TokenBuckets): number =>
  Object.values(buckets).reduce((sum, count) => sum + count, 0);

// Priced dollars per model, or token totals when a price is missing: either
// way the largest names the call's model.
const largestModel = (
  call: ModelCallRecord,
  weights: readonly (readonly [string, number])[]
): string =>
  weights.reduce<readonly [string, number] | undefined>(
    (best, entry) => (best === undefined || entry[1] > best[1] ? entry : best),
    undefined
  )?.[0] ?? call.model;

// The CLI's own figure or, when it gave none, `pricedPart` as a minimum.
const cliPriced = (call: ModelCallRecord, pricedPart: number): PricedCall => {
  const model = largestModel(
    call,
    Object.entries(call.usageByModel).map(([name, buckets]) => [
      name,
      tokenTotal(buckets),
    ])
  );

  return call.cliCostUsd > 0 ?
      {costUsd: call.cliCostUsd, model}
    : {costUsd: pricedPart, isMinimum: true, model};
};

/**
 * Ledger-priced dollars per call (`token-pricing-lib.sh`), in call order,
 * each with its costliest model. Each model of a call is priced on its own
 * row so the costliest is known. When pricing fails, or a call reported no
 * usage, used a model with no price, or used one whose price rises with the
 * prompt and passed that size in total (the CLI reports only totals, so which
 * of its requests were long is unknown), the CLI's own figure stands and the
 * model with the most tokens is named (`call.model` when no usage was
 * reported). With no CLI figure either, as when the call was killed, the
 * priced part stands as a minimum.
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
  const rows = calls.flatMap((call) =>
    Object.entries(call.usageByModel).map(([model, buckets]) => ({
      by_model: {[model]: buckets},
      ts: date,
    }))
  );
  const priced = runBounded({effects, root}, PRICING_TIMEOUT_SECONDS, {
    argv: [
      'bash',
      '-c',
      '. "$1" && gaia_rates_load "$2" && jq -c --argjson rates "$GAIA_RATES_JSON" "$GAIA_PRICING_JQ_DEFS [.[] | priced_row(.) | {dollars, split_unknown: (.split_unknown // []), unpriced}]"',
      'price-calls',
      path.join(machineryRoot, '.gaia/scripts/token-pricing-lib.sh'),
      mainRoot,
    ],
    input: JSON.stringify(rows),
  });
  const answer = pricedRowsSchema.safeParse(parseJson(priced.stdout));

  if (!answer.success || answer.data.length !== rows.length) {
    return calls.map((call) => cliPriced(call, 0));
  }

  let next = 0;

  return calls.map((call) => {
    const models = Object.keys(call.usageByModel);
    const pricedRows = answer.data.slice(next, next + models.length);

    next += models.length;

    const costUsd = pricedRows.reduce((sum, row) => sum + row.dollars, 0);

    // `priced_row` drops a key without the `claude-` prefix (a Bedrock id, say)
    // and reports nothing unpriced for it.
    if (
      models.length === 0 ||
      models.some((model) => !model.startsWith('claude-')) ||
      pricedRows.some(
        (row) => row.unpriced.length > 0 || row.split_unknown.length > 0
      )
    ) {
      return cliPriced(call, costUsd);
    }

    return {
      costUsd,
      model: largestModel(
        call,
        models.map((model, index) => [model, pricedRows[index]?.dollars ?? 0])
      ),
    };
  });
};
