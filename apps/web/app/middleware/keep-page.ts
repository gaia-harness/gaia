import type {DataStrategyFunctionArgs, MiddlewareFunction} from 'react-router';
import {data, replace} from 'react-router';
import {keepScroll} from '~/hooks/use-keep-scroll';

export type KeptPage = {
  /** The address on screen, with the router's `basename`. */
  href: string;
  /** By route id. `undefined` for a route whose loader failed or returned nothing. */
  loaderData: Readonly<Record<string, unknown>>;
  loadFailed: Message;
  /** The path of `href`. */
  pathname: string;
  /** The address being navigated to, with the router's `basename`. */
  pendingHref: string | undefined;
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

const answerFailedLoad = (
  current: KeptPage,
  results: Results,
  {isNewPage, isPageLoad}: {isNewPage: boolean; isPageLoad: boolean}
): Results => {
  const answers = Object.entries(results).map(([id, outcome]) => {
    if (!isFailedLoad(outcome)) return [id, outcome] as const;

    // Without a result a fetcher keeps what it has.
    if (!isPageLoad) {
      return [id, {result: undefined, type: 'data' as const}] as const;
    }

    const result =
      !isNewPage || id === 'root' ? current.loaderData[id] : undefined;

    return [
      id,
      result === undefined ? outcome : {result, type: 'data' as const},
    ] as const;
  });

  // An error left in place shows an error page, which needs no message.
  if (answers.every(([, {type}]) => type === 'data')) current.loadFailed.show();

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
  const isPost = request.method !== 'GET';

  // The message about an earlier post is out of date once another one starts.
  if (isPost) page?.sendFailed.close();

  const results = await next();

  if (!page || request.signal.aborted) return results;

  // A page load has the root's data, and a fetcher's load does not. After a
  // refused post the router loads a new page without the root's. A fetcher
  // reloaded with a page has the page's initiator, so that alone is not enough.
  const isPageLoad =
    !isPost &&
    ('root' in results ||
      (initiator !== 'fetcher' &&
        page.pendingHref !== undefined &&
        isSameAddress(url, new URL(page.pendingHref, url))));
  const isNewPage = isPageLoad && !isSamePath(url.pathname, page.pathname);

  // A new page, or its error page, takes the place of the one they are about.
  if (isNewPage) {
    page.sendFailed.close();
    page.loadFailed.close();
  }

  const failures = Object.values(results).filter((outcome) =>
    isPost ? isFailedPost(outcome) : isFailedLoad(outcome)
  );

  if (failures.length === 0) {
    // After a refused post the router asks for the page again but loads nothing.
    if (!isPost && Object.keys(results).length > 0) page.loadFailed.close();

    return results;
  }

  for (const {result} of failures) {
    // eslint-disable-next-line no-console -- the page stays, so nothing else shows the error
    console.error(result);
  }

  if (!isPost) return answerFailedLoad(page, results, {isNewPage, isPageLoad});

  // A change of query alone leaves the page too: it can be what opened the form.
  const isLeavingPage =
    initiator === 'navigation' && !isSameAddress(url, new URL(page.href, url));

  // A fetcher's post leaves the page where it is.
  return answerFailedPost(page, results, isLeavingPage);
};
