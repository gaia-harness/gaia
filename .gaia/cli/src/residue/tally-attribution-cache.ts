/**
 * Attribution-cache helpers of `gaia residue-tally`: the caching resolver and
 * the incremental merge onto the cache. See `tally.ts`.
 */
import {attributeBody} from './attribution.js';
import {
  attributionBodyDigest,
  prCacheKey,
  resolutionCacheKey,
} from './cache.js';
import type {AttributionCache} from './cache.js';
import type {CandidateInputPr} from './compute-candidates.js';
import type {CorpusProvider, MergedPrsResult} from './corpus.js';
import {resolveCitedLine} from './resolve.js';
import type {ResolveCandidate, ResolvedCandidate} from './resolve.js';

// Deliberately an if-statement, not a `a > b ? a : b` reduce: these are ISO
// date strings, not numbers, and `Math.max` would coerce them to NaN.
const latestIsoTimestamp = (timestamps: readonly string[]): null | string => {
  let latest: null | string = null;

  for (const timestamp of timestamps) {
    if (latest === null || timestamp > latest) latest = timestamp;
  }

  return latest;
};

// Wraps the real resolver with the attribution cache's permanent
// `<sha>:<path>:<line>` result cache (mutates `cache.resolutions` in place;
// the caller persists it once at the end of the run).
export const makeCachingResolve =
  (
    cache: AttributionCache,
    provider: CorpusProvider
  ): ((candidate: ResolveCandidate) => ResolvedCandidate) =>
  (candidate) => {
    const key = resolutionCacheKey(
      candidate.headSha,
      candidate.path,
      candidate.line
    );
    const cached = cache.resolutions[key];

    if (cached !== undefined) return cached;

    const resolved = resolveCitedLine(provider, candidate);

    cache.resolutions[key] = resolved;

    return resolved;
  };

// Merges an incremental `mergedPrs` read onto the existing cache: seeds with
// every previously-cached pull request, then overlays the freshly-read ones,
// reusing a cached attribution only when the head SHA **and** the digest of
// the body that attribution was computed from both still match. The SHA alone
// is not enough: editing a merged pull request's body is the natural repair
// for a key reported in `malformed[]`, and that edit moves no SHA. The digest
// is compared only for the pull requests this read returned, so seeing such an
// edit depends on `incrementalWindowStart` having lowered the window far
// enough to return them.
export const mergeAttributionCache = (
  cache: AttributionCache,
  mergedPrsResult: MergedPrsResult & {ok: true}
): {prs: CandidateInputPr[]; updatedCache: AttributionCache} => {
  const updatedCache: AttributionCache = {...cache, prs: {...cache.prs}};
  const prMap = new Map<number, CandidateInputPr>();

  for (const [key, entry] of Object.entries(cache.prs)) {
    const prNumber = Number.parseInt(key, 10);

    if (Number.isInteger(prNumber)) {
      prMap.set(prNumber, {
        attribution: entry.attribution,
        headRefOid: entry.headRefOid,
        mergedAt: entry.mergedAt,
        number: prNumber,
      });
    }
  }

  for (const pr of mergedPrsResult.prs) {
    const existing = updatedCache.prs[prCacheKey(pr.number)];
    const digest = attributionBodyDigest(pr.body);
    const attribution =
      existing?.headRefOid === pr.headRefOid && existing.bodyDigest === digest ?
        existing.attribution
      : attributeBody(pr.body);

    updatedCache.prs[prCacheKey(pr.number)] = {
      attribution,
      bodyDigest: digest,
      headRefOid: pr.headRefOid,
      mergedAt: pr.mergedAt,
    };

    prMap.set(pr.number, {
      attribution,
      headRefOid: pr.headRefOid,
      mergedAt: pr.mergedAt,
      number: pr.number,
    });
  }

  const prs = [...prMap.values()];
  const mergedAts = prs.map((pr) => pr.mergedAt);
  const highWaterMerged = latestIsoTimestamp(mergedAts);

  updatedCache.high_water_merged_at =
    highWaterMerged ?? cache.high_water_merged_at;

  return {prs, updatedCache};
};
