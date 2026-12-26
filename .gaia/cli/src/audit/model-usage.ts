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
 * `resumed` is the session the call continued, if any. An earlier call that
 * reported nothing, such as a killed one, is not known here: its spend stays
 * in the share of the next call.
 */
export const ownSpend = (
  run: object,
  reported: Spend,
  {resumed, sessionId}: {resumed?: string; sessionId: string}
): Spend => {
  const spends = reportedSpends.get(run) ?? new Map<string, Spend>();
  const session = resumed ?? sessionId;
  const earlier = spends.get(session);
  const usageByModel = Object.fromEntries(
    Object.entries(reported.usageByModel).map(([model, buckets]) => [
      model,
      subtractBuckets(buckets, earlier?.usageByModel[model]),
    ])
  );
  // Less than the session reported before is no total of it: a killed call
  // reports nothing, for one. Such figures are the call's own.
  const isSessionTotal =
    Object.keys(earlier?.usageByModel ?? {}).every(
      (model) => model in usageByModel
    ) &&
    Object.values(usageByModel).every((buckets) =>
      Object.values(buckets).every((count) => count >= 0)
    );

  if (!isSessionTotal) return reported;

  if (session !== '') spends.set(session, reported);

  reportedSpends.set(run, spends);

  return {
    cliCostUsd: Math.max(0, reported.cliCostUsd - (earlier?.cliCostUsd ?? 0)),
    usageByModel,
  };
};
