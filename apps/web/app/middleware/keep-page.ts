import type {DataStrategyFunctionArgs, MiddlewareFunction} from 'react-router';
import {data, isRouteErrorResponse, replace} from 'react-router';
import {keepScroll} from '~/hooks/use-save-preference';

export type KeptPage = {
  /** The address on screen, with the router's `basename`. */
  href: string;
  loaderData: ReadonlyMap<string, unknown>;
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

// The loads that failed and have not loaded since, by address, with the order
// they failed in. The message stays up while one is left.
const failedLoads = new Map<string, number>();
let requestCount = 0;

/** Before a retry, which fails again only for what is still on the page. */
export const forgetFailedLoads = (): void => {
  failedLoads.clear();
};

// A navigation reloads the page's fetchers too, and those requests look like the
// page's own except for their address.
const fetcherHrefs = new Set<string>();

// A `basename` alone is an address both with and without its trailing slash.
const isSamePath = (a: string, b: string): boolean =>
  a === b || a === `${b}/` || `${a}/` === b;

// A redirect and a 4xx are answers. A 5xx, or no answer at all, is a failure.
const isFailure = ({result, type}: Results[string]): boolean =>
  type === 'error' &&
  !(result instanceof Response) &&
  (!isRouteErrorResponse(result) || result.status >= 500);

type Load = {
  href: string;
  isPageLoad: boolean;
  isSamePage: boolean;
  startedAt: number;
};

const closeMessagesAfterLoad = (
  current: KeptPage,
  {href, isPageLoad, isSamePage, startedAt}: Load
): void => {
  failedLoads.delete(href);

  if (isPageLoad) {
    for (const [failedHref, failedAt] of failedLoads) {
      if (failedAt < startedAt) failedLoads.delete(failedHref);
    }

    if (!isSamePage) current.sendFailed.close();
  }

  if (failedLoads.size === 0) current.loadFailed.close();
};

const answerFailedLoad = (
  current: KeptPage,
  results: Results,
  {href, isPageLoad, isSamePage, startedAt}: Load
): Results => {
  const answers = Object.entries(results).map(([id, outcome]) => {
    if (!isFailure(outcome)) return [id, outcome] as const;

    // The page's data is not the fetcher's, even at the same address. Without a
    // result the fetcher keeps what it has.
    if (!isPageLoad) {
      return [id, {result: undefined, type: 'data' as const}] as const;
    }

    const loaderData =
      isSamePage || id === 'root' ? current.loaderData.get(id) : undefined;

    return [
      id,
      loaderData === undefined ? outcome : (
        {result: loaderData, type: 'data' as const}
      ),
    ] as const;
  });

  // An error left in place shows an error page, which needs no message.
  if (answers.every(([, {type}]) => type === 'data')) {
    failedLoads.set(href, startedAt);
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
 * would replace it with the nearest `ErrorBoundary`, which for a request that
 * got no answer is the root's.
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
  else if (initiator === 'fetcher') fetcherHrefs.add(href);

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
    if (!isPost) closeMessagesAfterLoad(page, load);

    return results;
  }

  for (const {result} of failures) {
    // eslint-disable-next-line no-console -- the page stays, so nothing else shows the error
    console.error(result);
  }

  // A fetcher's post leaves the page where it is.
  return isPost ?
      answerFailedPost(page, results, initiator === 'navigation' && !isSamePage)
    : answerFailedLoad(page, results, load);
};
