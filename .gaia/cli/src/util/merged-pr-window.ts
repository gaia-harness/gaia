/**
 * Reads the merged pull requests a search matches, past the search API's result
 * cap, for up to `MERGED_PR_WINDOW_MAX_PAGES` pages.
 *
 * `gh pr list --search` runs on GitHub's search API, which returns at most
 * 1000 results and still exits 0, so `--limit` above that is ignored and one
 * query cannot tell a 1000-PR window from a larger one it cut short. `gh` has
 * no cursor or page flag, so a full page is never treated as complete: the
 * walk re-queries with an upper bound at that page's oldest `createdAt` until
 * a page comes back short.
 *
 * The cursor has to be the sort key. Pages come back newest-created first, so
 * a bound on `mergedAt` would skip a PR created before a page's cutoff but
 * merged after that page's oldest merge, a PR left open across the boundary,
 * which lands in neither page. `sort:created-desc` pins that order rather
 * than relying on the search default.
 *
 * `gh pr list` also returns only a pull request's first `LISTED_REVIEWS_CEILING`
 * reviews, the oldest, so one listed with that many is read again on its own:
 * `gh pr view` returns them all.
 */
import {GH_TIMEOUT_SECONDS} from '../audit/step-helpers.js';
import {runGh} from './run-process.js';

export const MERGED_PR_PAGE_CEILING = 1000;

export const MERGED_PR_WINDOW_MAX_PAGES = 20;

export const LISTED_REVIEWS_CEILING = 100;

export type MergedPrWindow<T> =
  {ok: false} | {ok: true; prs: T[]; truncated: boolean};

type ReadOptions = {
  cwd: string;
  /** `--json` fields beyond the `number` and `createdAt` the walk needs. */
  fields: readonly string[];
  /** The `merged:>=` lower bound, or null for every merged PR. */
  sinceIso: null | string;
};

type WindowRecord = {createdAt: string; number: number; reviews?: unknown};

const readJson = (
  cwd: string,
  args: readonly string[],
  timeoutSeconds?: number
): unknown => {
  const result = runGh([...args], {cwd, timeoutSeconds});

  if (result.exitCode !== 0) return null;

  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
};

const readPage = <T>(
  cwd: string,
  json: string,
  searchClauses: readonly string[]
): null | T[] => {
  const parsed = readJson(cwd, [
    'pr',
    'list',
    '--state',
    'merged',
    '--json',
    json,
    '--limit',
    String(MERGED_PR_PAGE_CEILING),
    '--search',
    searchClauses.join(' '),
  ]);

  return Array.isArray(parsed) ? (parsed as T[]) : null;
};

// Deliberately an if-statement, not a `a < b ? a : b` reduce: `createdAt` is
// an ISO date string, and `Math.min` would coerce it to NaN.
const oldestCreatedAt = (page: readonly WindowRecord[]): string => {
  let oldest = page[0]?.createdAt ?? '';

  for (const pr of page) {
    if (pr.createdAt < oldest) oldest = pr.createdAt;
  }

  return oldest;
};

// Null when any of the second reads fails, so a cut-off list never passes for
// the whole one.
const withEveryReview = <T extends WindowRecord>(
  cwd: string,
  json: string,
  prs: readonly T[]
): null | T[] => {
  const complete: T[] = [];

  for (const pr of prs) {
    const isCutOff =
      Array.isArray(pr.reviews) && pr.reviews.length >= LISTED_REVIEWS_CEILING;
    const whole =
      isCutOff ?
        (readJson(
          cwd,
          ['pr', 'view', String(pr.number), '--json', json],
          GH_TIMEOUT_SECONDS
        ) as null | T)
      : pr;

    if (whole === null) return null;

    complete.push(whole);
  }

  return complete;
};

/**
 * `truncated` is true when every page in the budget came back full, so the
 * window holds PRs created earlier than any read.
 */
export const readMergedPrWindow = <T extends WindowRecord>({
  cwd,
  fields,
  sinceIso,
}: ReadOptions): MergedPrWindow<T> => {
  const json = [...new Set(['createdAt', 'number', ...fields])].join(',');
  const ordered = [
    ...(sinceIso === null ? [] : [`merged:>=${sinceIso}`]),
    'sort:created-desc',
  ];
  const byNumber = new Map<number, T>();

  const finish = (truncated: boolean): MergedPrWindow<T> => {
    const prs = withEveryReview(cwd, json, [...byNumber.values()]);

    return prs === null ? {ok: false} : {ok: true, prs, truncated};
  };
  let upperBoundClause: null | string = null;

  for (let pages = 0; pages < MERGED_PR_WINDOW_MAX_PAGES; pages += 1) {
    const clauses: readonly string[] =
      upperBoundClause === null ? ordered : [...ordered, upperBoundClause];
    const page: null | T[] = readPage<T>(cwd, json, clauses);

    if (page === null) return {ok: false};

    for (const pr of page) byNumber.set(pr.number, pr);

    if (page.length < MERGED_PR_PAGE_CEILING) return finish(false);

    upperBoundClause = `created:<=${oldestCreatedAt(page)}`;
  }

  return finish(true);
};
