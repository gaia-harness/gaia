/** The model CLI's per-model usage, mapped to the usage ledger's buckets. */
import type {TokenBuckets} from './state.js';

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
