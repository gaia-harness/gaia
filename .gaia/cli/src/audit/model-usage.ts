/** The model CLI's per-model usage in the usage ledger's buckets, and one call's own share of it. */
import type {ModelCallRecord, TokenBuckets} from './state.js';

type ModelUsageEntry = {
  cacheCreationEphemeral1hInputTokens?: number;
  cacheCreationEphemeral5mInputTokens?: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
};

/** The child's per-model usage in the usage ledger's bucket names. */
export const usageBuckets = (
  modelUsage: unknown
): Record<string, TokenBuckets> => {
  if (modelUsage === null || typeof modelUsage !== 'object') return {};

  return Object.fromEntries(
    Object.entries(modelUsage as Record<string, ModelUsageEntry>).map(
      ([model, entry]) => {
        const oneHour = entry.cacheCreationEphemeral1hInputTokens ?? 0;
        const fiveMinutes =
          entry.cacheCreationEphemeral5mInputTokens ??
          (entry.cacheCreationInputTokens ?? 0) - oneHour;

        return [
          model,
          {
            cache_read: entry.cacheReadInputTokens ?? 0,
            cache_write_1h: oneHour,
            cache_write_5m: fiveMinutes,
            fresh_input: entry.inputTokens ?? 0,
            output: entry.outputTokens ?? 0,
          },
        ];
      }
    )
  );
};

type Spend = Pick<ModelCallRecord, 'cliCostUsd' | 'usageByModel'>;

// What each session last reported, per run: its model context is the key.
const reportedSpends = new WeakMap<object, Map<string, Spend>>();

const subtractBuckets = (
  from: TokenBuckets,
  part: TokenBuckets | undefined
): TokenBuckets =>
  part === undefined ? from : (
    {
      cache_read: from.cache_read - part.cache_read,
      cache_write_1h: from.cache_write_1h - part.cache_write_1h,
      cache_write_5m: from.cache_write_5m - part.cache_write_5m,
      fresh_input: from.fresh_input - part.fresh_input,
      output: from.output - part.output,
    }
  );

/**
 * A call's own share of `reported`. A call that resumes a session reports the
 * whole session so far, so what the session reported before is taken off.
 * `resumed` is the session the call continued, if any. A call that reported
 * no tokens and no cost, such as a killed one, is not known here: its spend
 * stays in the share of the session's next call. When a call reported a cost
 * and no tokens, its share of the cost is recorded at once, and only its tokens
 * wait for that next call.
 */
export const ownSpend = (
  run: object,
  reported: Spend,
  {resumed, sessionId}: {resumed?: string; sessionId: string}
): Spend => {
  const hasTokens = Object.values(reported.usageByModel).some((buckets) =>
    Object.values(buckets).some((count) => count > 0)
  );

  if (!hasTokens && reported.cliCostUsd <= 0) return reported;

  const spends = reportedSpends.get(run) ?? new Map<string, Spend>();
  const earlier = resumed === undefined ? undefined : spends.get(resumed);
  const usageByModel = Object.fromEntries(
    Object.entries(reported.usageByModel).map(([model, buckets]) => [
      model,
      subtractBuckets(buckets, earlier?.usageByModel[model]),
    ])
  );
  // A session that reports fewer tokens than before started its totals again.
  // Only tokens are compared, so totals that start again with no count below
  // the earlier ones are under-counted.
  const isRestarted =
    hasTokens &&
    (Object.keys(earlier?.usageByModel ?? {}).some(
      (model) => !(model in usageByModel)
    ) ||
      Object.values(usageByModel).some((buckets) =>
        Object.values(buckets).some((count) => count < 0)
      ));
  // A call can report tokens and no cost: the session's earlier cost is kept to
  // take off its next call's, unless its totals started again.
  const sessionCostUsd =
    reported.cliCostUsd <= 0 && !isRestarted ?
      (earlier?.cliCostUsd ?? 0)
    : reported.cliCostUsd;

  reportedSpends.set(
    run,
    spends.set(resumed ?? sessionId, {
      cliCostUsd: sessionCostUsd,
      usageByModel:
        hasTokens ? reported.usageByModel : (earlier?.usageByModel ?? {}),
    })
  );

  const cliCostUsd =
    earlier === undefined ?
      reported.cliCostUsd
    : Math.max(0, reported.cliCostUsd - earlier.cliCostUsd);

  // Zeroed model entries would be priced at $0 in place of the CLI's figure.
  if (!hasTokens) return {cliCostUsd, usageByModel: {}};

  return earlier === undefined || isRestarted ?
      reported
    : {cliCostUsd, usageByModel};
};
