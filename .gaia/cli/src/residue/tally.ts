/**
 * `gaia residue-tally [--count-only] [--exclude-token <token>]...`
 *
 * The `/gaia-residue` deterministic primitive: an I/O shell around
 * `compute-candidates.ts`'s pure core, structured like `gaia codify-tally`
 * (`../codify/tally.ts`). Reads the merged pull-request corpus and the
 * tech-debt issue corpus through the injectable `CorpusProvider` seam,
 * attributes each body through the incremental attribution cache, suppresses
 * on the filer's three arms plus the dismissal store, resolves the emitted
 * batch's cited lines, and prints the frozen JSON contract to stdout.
 *
 * Exits 0 on every read outcome (invalid arguments exit 1): a failed read of
 * the merged-PR window or of the tech-debt issue list is reported through
 * `gh_ok`, never a non-zero exit, so the statusline refresher and the skill
 * never treat a network outage as a crash.
 */
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {
  readAttributionCache,
  readCursor,
  writeAttributionCache,
} from './cache.js';
import type {AttributionCache} from './cache.js';
import {computeCandidates} from './compute-candidates.js';
import {resolveProvider} from './corpus.js';
import {unresolvedResolver} from './resolve.js';
import {readKeepWindowDays, readStore} from './store.js';
import type {SuppressionMode} from './store.js';
import {
  makeCachingResolve,
  mergeAttributionCache,
} from './tally-attribution-cache.js';
import {buildFailureEmit, cursorForEmit, printEmit} from './tally-emit.js';
import type {WindowEmit} from './tally-emit.js';
import {decodeToken, HOLD_TOKEN_PATTERN} from './token.js';

const HELP_TEXT = `Usage: gaia residue-tally [options]

  Reads the merged pull-request corpus, attributes each body's keyed audit
  residue, suppresses a candidate the tech-debt filer would refuse or the
  dismissal store still suppresses, resolves the emitted batch's cited line,
  and prints the candidate list as JSON.

  --count-only      No head fetch and no per-candidate line resolution (one
                     git rev-parse still finds the repo root). Every
                     candidate carries resolution "unresolved"; store
                     suppression matches on path and line alone
                     (count_approximate: true).

  --exclude-token <token>
                    Leave the candidate with this hold_token out of the
                     batch, remaining_count and unheld_aged_count;
                     aged_candidate_count still counts it. A cursor_token
                     holds every candidate on its coordinate. Repeatable: a sweep
                     passes every candidate it held this run, so none
                     refills a batch.

  One call emits one batch, capped at GAIA_RESIDUE_CAP (default 25); a
  sweep re-runs the tally after each batch.

  Network failures are non-fatal: a failed read of either the merged-PR
  window or the tech-debt issue list emits gh_ok: false with an empty
  candidate list, and the command still exits 0.
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);
const DEFAULT_CAP = 25;

type RunOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
};

const parseCapEnvironment = (env: NodeJS.ProcessEnv): number => {
  const raw = env.GAIA_RESIDUE_CAP;

  if (raw === undefined) return DEFAULT_CAP;

  const parsed = Number.parseInt(raw, 10);

  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_CAP;
};

const parseArgs = (
  argv: readonly string[]
):
  | {error: string}
  | {value: {countOnly: boolean; excludeTokens: Set<string>}} => {
  let countOnly = false;
  const excludeTokens = new Set<string>();

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];

    if (token === '--count-only') {
      countOnly = true;
    } else if (token === '--exclude-token') {
      index += 1;
      const value = argv[index];

      if (
        value === undefined ||
        !(HOLD_TOKEN_PATTERN.test(value) || decodeToken(value).ok)
      ) {
        return {error: '--exclude-token needs a hold_token or a cursor_token'};
      }

      excludeTokens.add(value);
    } else {
      return {error: `unknown argument: ${token}`};
    }
  }

  return {value: {countOnly, excludeTokens}};
};

// The merge date the incremental read starts from. Normally the cache's
// high-water mark, but a body digest can only see an edit on a pull request
// the window still re-reads, and after one full run that window starts at the
// NEWEST merge: precisely the pull request least likely to need re-reading.
// Repairing a key this tally reported as malformed is an edit to an older
// merged body, so lower the start to the oldest merge still carrying one.
//
// State the cost honestly, because it is larger than it looks. `mergedPrs`
// takes a DATE, so the widening is not bounded by how many malformed keys
// exist but by the AGE of the oldest one: a single unrepaired key on the
// oldest merged pull request admits every pull request merged since it.
// Nothing retires a malformed entry either, since an unrepaired body keeps its
// digest and so keeps its `malformed[]`, so the window stays at that width on
// every run until the key is repaired. It is wide and persistent, not wide and
// transient.
//
// That is why `--count-only` never widens. The statusline refresher calls it
// on every tick, and a permanently full-corpus `gh pr list --json body` there
// is exactly the standing cost the incremental cache exists to prevent. The
// price of excluding it is bounded and one-directional: between a repair and
// the next interactive run, the refresher's counts omit the repaired entry, so
// the nudge under-reports rather than inventing work. The interactive run pays
// the wide read, sees the repair, and rewrites the cache the refresher then
// reads.
//
// Only malformed keys earn the widening at all. Any other body edit is equally
// invisible on an older merge, but nothing tells an operator to make one.
const incrementalWindowStart = (
  cache: AttributionCache,
  countOnly: boolean
): null | string => {
  const highWater = cache.high_water_merged_at;

  if (highWater === null || countOnly) return highWater;

  let oldestMalformed: null | string = null;

  for (const entry of Object.values(cache.prs)) {
    const carriesMalformed = entry.attribution.malformed.length > 0;

    if (
      carriesMalformed &&
      (oldestMalformed === null || entry.mergedAt < oldestMalformed)
    ) {
      oldestMalformed = entry.mergedAt;
    }
  }

  if (oldestMalformed === null) return highWater;

  return oldestMalformed < highWater ? oldestMalformed : highWater;
};

const resolveRoot = (cwd: string): string => {
  try {
    return resolveRepoRoot(cwd);
  } catch {
    return cwd;
  }
};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const [first] = argv;

  if (first !== undefined && HELP_TOKENS.has(first)) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const now = (options.now ?? (() => new Date()))();

  const parsed = parseArgs(argv);

  if ('error' in parsed) {
    structuredError({
      code: 'invalid_arguments',
      message: parsed.error,
      subcommand: 'residue-tally',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const cap = parseCapEnvironment(env);
  const provider = resolveProvider(cwd, env);

  const repoRoot = resolveRoot(cwd);
  const keepWindowDays = readKeepWindowDays(env);
  const {records: storeRecords, skipped: storeSkipped} = readStore(repoRoot);
  const cursor = readCursor(repoRoot);
  const cache = readAttributionCache(repoRoot);
  const emitCursor = cursorForEmit(cursor);

  const mergedPrsResult = provider.mergedPrs(
    incrementalWindowStart(cache, parsed.value.countOnly)
  );

  if (!mergedPrsResult.ok) {
    printEmit(
      buildFailureEmit({
        cap,
        countOnly: parsed.value.countOnly,
        cursor: emitCursor,
        storeSkipped,
        totalKeyedCount: 0,
        window: {
          high_water_merged_at: cache.high_water_merged_at,
          mode: cache.high_water_merged_at === null ? 'full' : 'incremental',
          truncated: false,
        },
      })
    );

    return EXIT_CODES.OK;
  }

  const {prs, updatedCache} = mergeAttributionCache(cache, mergedPrsResult);
  const totalKeyedCount = prs.reduce(
    (sum, pr) => sum + pr.attribution.entries.length,
    0
  );
  const windowEmit: WindowEmit = {
    high_water_merged_at: updatedCache.high_water_merged_at,
    mode: cache.high_water_merged_at === null ? 'full' : 'incremental',
    truncated: mergedPrsResult.truncated,
  };

  const issuesResult = provider.techDebtIssues();

  if (!issuesResult.ok) {
    writeAttributionCache(repoRoot, updatedCache);
    printEmit(
      buildFailureEmit({
        cap,
        countOnly: parsed.value.countOnly,
        cursor: emitCursor,
        storeSkipped,
        totalKeyedCount,
        window: windowEmit,
      })
    );

    return EXIT_CODES.OK;
  }

  const suppressionMode: SuppressionMode =
    parsed.value.countOnly ? 'coordinate-only' : 'content-bound';
  const resolve =
    parsed.value.countOnly ?
      unresolvedResolver
    : makeCachingResolve(updatedCache, provider);

  const result = computeCandidates({
    cap,
    cursor,
    excludeTokens: parsed.value.excludeTokens,
    issues: issuesResult.issues,
    keepWindowDays,
    now,
    prs,
    resolve,
    storeRecords,
    suppressionMode,
  });

  writeAttributionCache(repoRoot, updatedCache);

  printEmit({
    aged_candidate_count: result.aged_candidate_count,
    candidate_count: result.candidate_count,
    candidates: result.candidates,
    cap,
    count_approximate: parsed.value.countOnly,
    cursor: emitCursor,
    gh_ok: true,
    malformed: result.malformed,
    remaining_count: result.remaining_count,
    schema: 'v1',
    store_skipped: storeSkipped,
    total_keyed_count: result.total_keyed_count,
    unheld_aged_count: result.unheld_aged_count,
    window: windowEmit,
  });

  return EXIT_CODES.OK;
};
