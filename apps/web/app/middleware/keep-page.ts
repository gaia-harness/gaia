import type {
  createMemoryRouter,
  DataStrategyFunctionArgs,
  MiddlewareFunction,
} from 'react-router';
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
  /** Read `router.state` when it is needed: it is the state at that moment. */
  router: Pick<ReturnType<typeof createMemoryRouter>, 'createHref' | 'state'>;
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

// The loads that failed and have not loaded since, by fetcher, each with the
// number of requests started before it failed. The message stays up while one is
// left.
const failedLoads = new Map<Load['fetcherId'], number>();
let requestCount = 0;

// The key of the fetcher that last loaded an address, by that address. A reload
// asks for it again, and nothing else in that request names the fetcher.
const fetcherKeys = new Map<string, string>();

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

const isSameAddress = (a: URL, b: URL): boolean =>
  isSamePath(a.pathname, b.pathname) &&
  getQuery(a.search) === getQuery(b.search);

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
// so is a 2xx.
const isFailedLoad = ({result, type}: Results[string]): boolean => {
  if (type !== 'error') return false;

  const status = getStatus(result) ?? 500;

  return !(status >= 300 && status < 500);
};

// An `Error` under any status is a failure too: a `clientAction` threw after its
// server call was answered, and React Router wraps it with the server's status.
const isFailedPost = (outcome: Results[string]): boolean =>
  isFailedLoad(outcome) ||
  (outcome.type === 'error' &&
    (outcome.result as Thrown | undefined)?.data instanceof Error);

type Load = {
  /** Which fetcher asked: `undefined` for the page itself. */
  fetcherId: string | undefined;
  isSamePage: boolean;
  /** The order the requests started in. */
  startedAt: number;
  url: URL;
};

/** The page's own request asks for the address the router goes to, or is on. */
const isPageAddress = ({router}: KeptPage, url: URL): boolean => {
  const {location, navigation} = router.state;

  return isSameAddress(
    url,
    new URL(router.createHref(navigation.location ?? location), url)
  );
};

const getFetcherId = (
  {router}: KeptPage,
  href: string,
  isFetcherCall: boolean
): string => {
  const loading = [...router.state.fetchers].filter(
    ([, {state}]) => state === 'loading'
  );

  // With two at once, nothing tells which of them this request belongs to.
  if (isFetcherCall && loading.length === 1) {
    const [[key]] = loading;
    fetcherKeys.set(href, key);

    return key;
  }

  return fetcherKeys.get(href) ?? href;
};

/**
 * For a Try again, whose reload skips a fetcher that is no longer on the page and
 * records one that fails again, and for a new page, which most fetchers do not
 * outlive.
 */
export const forgetFetcherFailures = (): void => {
  for (const fetcherId of failedLoads.keys()) {
    if (fetcherId !== undefined) failedLoads.delete(fetcherId);
  }
};

const closeMessagesAfterLoad = (
  current: KeptPage,
  {fetcherId, isSamePage, startedAt}: Load
): void => {
  if (fetcherId === undefined && !isSamePage) {
    forgetFetcherFailures();
    current.sendFailed.close();
  }

  const failedAt = failedLoads.get(fetcherId);

  if (failedAt !== undefined && failedAt < startedAt) {
    failedLoads.delete(fetcherId);
  }

  if (failedLoads.size === 0) current.loadFailed.close();
};

const answerFailedLoad = (
  current: KeptPage,
  results: Results,
  {fetcherId, isSamePage, url}: Load
): Results => {
  const isPageLoad = fetcherId === undefined;

  // The error page of a new page takes this one's place. Its Try again loads that
  // page, which answers for nothing that failed on this one, so it all ends here.
  if (isPageLoad && !isSamePage) {
    failedLoads.clear();
    current.sendFailed.close();
    current.loadFailed.close();
  }

  const answers = Object.entries(results).map(([id, outcome]) => {
    if (!isFailedLoad(outcome)) return [id, outcome] as const;

    // Without a result a fetcher keeps what it has. At the page's own address
    // this can also be the page, reloading after a fetcher's post, when the root
    // has a `shouldRevalidate` that left it out.
    if (!isPageLoad) {
      const result =
        isSameAddress(url, new URL(current.href, url)) ?
          current.loaderData[id]
        : undefined;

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
    failedLoads.set(fetcherId, requestCount);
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
      isFailedPost(outcome) ? {result, type: 'data' as const} : outcome,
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

  const results = await next();

  if (!page || request.signal.aborted) return results;

  const isSamePage = isSamePath(url.pathname, page.pathname);
  const isFetcherCall = initiator === 'fetcher';
  // A page load has the root's data, unless the root has a `shouldRevalidate`
  // that left it out. The page's reload after a fetcher's post has the fetcher as
  // its initiator too.
  const isPageLoad =
    'root' in results || (!isFetcherCall && isPageAddress(page, url));
  const load = {
    fetcherId:
      isPageLoad || isPost ? undefined : (
        getFetcherId(page, href, isFetcherCall)
      ),
    isSamePage,
    startedAt,
    url,
  };
  const failures = Object.values(results).filter((outcome) =>
    isPost ? isFailedPost(outcome) : isFailedLoad(outcome)
  );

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
  const isLeavingPage =
    initiator === 'navigation' && !isSameAddress(url, new URL(page.href, url));

  // A fetcher's post leaves the page where it is.
  return answerFailedPost(page, results, isLeavingPage);
};
