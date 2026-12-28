import type {DataStrategyFunctionArgs, MiddlewareFunction} from 'react-router';
import {data, replace} from 'react-router';
import {keepScroll} from '~/hooks/use-keep-scroll';

export type KeptPage = {
  /** The address on screen, with the router's `basename`. */
  href: string;
  /** By route id. A route whose loader failed has no key. */
  loaderData: Readonly<Record<string, unknown>>;
  loadFailed: Message;
  /** The path of `href`. */
  pathname: string;
  sendFailed: Message;
  /** The address on screen as a redirect takes it, without the `basename`. */
  url: string;
};

type Message = {close: () => void; show: () => void};

type Results = Awaited<
  ReturnType<DataStrategyFunctionArgs['runClientMiddleware']>
>;

let page: KeptPage | undefined;

export const setKeptPage = (next: KeptPage | undefined): void => {
  page = next;
};

type FailedLoad = Pick<Load, 'isPageLoad'> & {
  /** The number of requests started before it failed. */
  failedAt: number;
};

// The loads that failed and have not loaded since, by address. The message stays
// up while one is left.
const failedLoads = new Map<string, FailedLoad>();
let requestCount = 0;

// A navigation reloads the page's fetchers too, and those requests look like the
// page's own except for their address.
const fetcherHrefs = new Set<string>();

// A `basename` alone is an address both with and without its trailing slash.
const isSamePath = (a: string, b: string): boolean =>
  a === b || a === `${b}/` || `${a}/` === b;

// React Router adds an empty `index` to the address a form on an index route
// posts to.
const getQuery = (search: string): string =>
  new URLSearchParams(
    [...new URLSearchParams(search)].filter(
      ([name, value]) => name !== 'index' || value !== ''
    )
  ).toString();

type Thrown = null | {
  data?: unknown;
  init?: null | {status?: number};
  response?: {status?: number};
  status?: number;
};

// A `Response` and an error response hold it themselves, `data()` in its `init`
// and Ky's `HTTPError` in its `response`.
const getStatus = (thrown: unknown): number | undefined => {
  const error = thrown as Thrown | undefined;

  return error?.status ?? error?.init?.status ?? error?.response?.status;
};

// A redirect and a 4xx are answers. A 5xx, or no answer at all, is a failure, and
// so is a 2xx. So is an `Error` under any status: a `clientAction` threw after its
// server call was answered, and React Router wraps it with the server's status.
const isFailure = ({result, type}: Results[string]): boolean => {
  if (type !== 'error') return false;

  if ((result as Thrown | undefined)?.data instanceof Error) return true;

  const status = getStatus(result) ?? 500;

  return !(status >= 300 && status < 500);
};

type Load = {
  href: string;
  isPageLoad: boolean;
  isSamePage: boolean;
  /** The order the requests started in. */
  startedAt: number;
};

/**
 * For a Try again or a new page: a revalidation asks each fetcher for its latest
 * address, which can differ from the one that failed, and a fetcher that still
 * fails is recorded again.
 */
export const forgetFetcherFailures = (): void => {
  for (const [href, {isPageLoad}] of failedLoads) {
    if (!isPageLoad) failedLoads.delete(href);
  }
};

const closeMessagesAfterLoad = (
  current: KeptPage,
  {href, isPageLoad, isSamePage, startedAt}: Load
): void => {
  if (isPageLoad && !isSamePage) {
    forgetFetcherFailures();
    current.sendFailed.close();
  }

  for (const [failedHref, failed] of failedLoads) {
    // A page load answers for the page's earlier ones, but not for a fetcher's,
    // which it need not load again. Another fetcher can load from the same path,
    // so only the same address answers for a fetcher.
    const isAnswered = failedHref === href || (isPageLoad && failed.isPageLoad);

    if (isAnswered && failed.failedAt < startedAt) {
      failedLoads.delete(failedHref);
    }
  }

  if (failedLoads.size === 0) current.loadFailed.close();
};

const answerFailedLoad = (
  current: KeptPage,
  results: Results,
  {href, isPageLoad, isSamePage}: Load
): Results => {
  // The error page of a new page takes this one's place, so what belongs to this
  // one ends here: its Try again then loads the same page, which closes nothing.
  if (isPageLoad && !isSamePage) {
    forgetFetcherFailures();
    current.sendFailed.close();
    if (failedLoads.size === 0) current.loadFailed.close();
  }

  const answers = Object.entries(results).map(([id, outcome]) => {
    if (!isFailure(outcome)) return [id, outcome] as const;

    // Without a result a fetcher keeps what it has. At the page's own address
    // this can also be the page, reloading after a fetcher's post, when the root
    // has a `shouldRevalidate` that left it out.
    if (!isPageLoad) {
      const result = href === current.href ? current.loaderData[id] : undefined;

      return [id, {result, type: 'data' as const}] as const;
    }

    const isOnScreen =
      (isSamePage || id === 'root') && id in current.loaderData;

    return [
      id,
      isOnScreen ?
        {result: current.loaderData[id], type: 'data' as const}
      : outcome,
    ] as const;
  });

  // An error left in place shows an error page, which needs no message.
  if (answers.every(([, {type}]) => type === 'data')) {
    failedLoads.set(href, {failedAt: requestCount, isPageLoad});
    current.loadFailed.show();
  }

  return Object.fromEntries(answers);
};

const answerFailedPost = (
  current: KeptPage,
  results: Results,
  isLeavingPage: boolean
): Results => {
  if (isLeavingPage) keepScroll(current.url);

  current.sendFailed.show();

  // `null`, not `undefined`: a fetcher given `undefined` keeps the result of its
  // last post, so an earlier success would read as this one's. The 503 keeps the
  // router from loading the page's data again.
  const result =
    isLeavingPage ? replace(current.url) : data(null, {status: 503});

  return Object.fromEntries(
    Object.entries(results).map(([id, outcome]) => [
      id,
      isFailure(outcome) ? {result, type: 'data' as const} : outcome,
    ])
  );
};

/**
 * Keeps the page on screen when one of its data requests fails: React Router
 * would replace it with the nearest `ErrorBoundary`.
 *
 * React Router's docs call these results read-only in client middleware. This
 * answers with others all the same, so `.playwright/e2e/keep-page.spec.ts` is
 * the check that an update still honors them.
 */
export const keepPageMiddleware: MiddlewareFunction<Results> = async (
  args,
  next
) => {
  const {request, url} = args;
  // The name can change in any release; the type then stops matching.
  const {unstable_initiator: initiator} = args as Pick<
    DataStrategyFunctionArgs,
    'unstable_initiator'
  > &
    typeof args;
  const href = `${url.pathname}${url.search}`;
  const isPost = request.method !== 'GET';
  requestCount += 1;
  const startedAt = requestCount;

  // The message about an earlier post is out of date once another one starts.
  if (isPost) page?.sendFailed.close();
  // The page's own reload after a fetcher's post has this initiator too.
  else if (initiator === 'fetcher' && href !== page?.href) {
    fetcherHrefs.add(href);
  }

  const results = await next();

  if (!page || request.signal.aborted) return results;

  const isSamePage = isSamePath(url.pathname, page.pathname);
  // A page load has the root's data, unless the root has a `shouldRevalidate`
  // that left it out.
  const isPageLoad =
    'root' in results ||
    (initiator !== 'fetcher' &&
      (href === page.href || !fetcherHrefs.has(href)));
  const load = {href, isPageLoad, isSamePage, startedAt};
  const failures = Object.values(results).filter((item) => isFailure(item));

  if (failures.length === 0) {
    // After a refused post the router asks for the page again but loads nothing.
    const isNothingLoaded = isSamePage && Object.keys(results).length === 0;

    if (!isPost && !isNothingLoaded) closeMessagesAfterLoad(page, load);

    return results;
  }

  for (const {result} of failures) {
    // eslint-disable-next-line no-console -- the page stays, so nothing else shows the error
    console.error(result);
  }

  if (!isPost) return answerFailedLoad(page, results, load);

  // A change of query alone leaves the page too: it can be what opened the form.
  const isSameAddress =
    isSamePage &&
    getQuery(url.search) === getQuery(page.href.slice(page.pathname.length));

  // A fetcher's post leaves the page where it is.
  return answerFailedPost(
    page,
    results,
    initiator === 'navigation' && !isSameAddress
  );
};
