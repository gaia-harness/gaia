import type {MiddlewareFunction, RouteObject, ServerBuild} from 'react-router';
import {matchRoutes} from 'react-router';
import {fetchSite} from 'remix-utils/sec-fetch';

/**
 * A route that takes posts from other sites on purpose, such as a webhook,
 * exports `handle = {allowCrossOriginPosts: true} satisfies CrossOriginHandle`.
 */
export type CrossOriginHandle = {allowCrossOriginPosts: true};

type RouteManifest = ServerBuild['routes'];

type RouteModule = NonNullable<RouteManifest[string]>['module'];

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const isFromOwnOrigin = (request: Request): boolean => {
  const site = fetchSite(request);

  if (site) return site === 'same-origin';

  // Browsers leave `Sec-Fetch-Site` out on plain HTTP, except on localhost.
  const from = URL.parse(request.headers.get('Origin') ?? '');

  if (!from) return false;

  const to = new URL(request.url);

  // Behind a proxy that ends TLS the server sees `http:` for an `https:` page.
  return (
    from.host === to.host &&
    (from.protocol === to.protocol || from.protocol === 'https:')
  );
};

const getRouteTree = (manifest: RouteManifest, parentId = ''): RouteObject[] =>
  Object.values(manifest)
    .filter((route) => route !== undefined)
    .filter((route) => (route.parentId ?? '') === parentId)
    .map(({caseSensitive, id, index, path}) =>
      index ?
        {id, index, path}
      : {caseSensitive, children: getRouteTree(manifest, id), id, path}
    );

const getRouteModule = (
  {basename, routes}: Pick<ServerBuild, 'basename' | 'routes'>,
  pathname: string
): RouteModule | undefined => {
  const id = matchRoutes(getRouteTree(routes), pathname, basename)?.at(-1)
    ?.route.id;

  return id === undefined ? undefined : routes[id]?.module;
};

const allowsCrossOriginPosts = (handle: unknown): boolean =>
  (handle as Partial<CrossOriginHandle> | undefined)?.allowCrossOriginPosts ===
  true;

/**
 * Answers 403 to a direct post from anywhere but the app's own origin, another
 * subdomain included, when its route has neither a component nor an
 * `ErrorBoundary`. React Router checks the origin of every other post itself:
 * to a route that has one of them, and to a `.data` address.
 */
export const sameOriginMiddleware: MiddlewareFunction<Response> = async (
  {request, url},
  next
) => {
  if (
    SAFE_METHODS.has(request.method) ||
    new URL(request.url).pathname.endsWith('.data') ||
    isFromOwnOrigin(request)
  ) {
    return next();
  }

  // Imported here, not at the top: the build imports this file through the root
  // route, and a test that never gets this far needs no stand-in for it.
  const build = await import('virtual:react-router/server-build');
  const route = getRouteModule(build, url.pathname);

  if (
    route?.default ||
    route?.ErrorBoundary ||
    allowsCrossOriginPosts(route?.handle)
  ) {
    return next();
  }

  return new Response('Forbidden', {status: 403});
};
