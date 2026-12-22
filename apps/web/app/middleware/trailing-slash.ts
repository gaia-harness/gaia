import type {MiddlewareFunction} from 'react-router';
import {redirect} from 'react-router';
import {resolveLocalRedirect} from '~/utils/http';

/**
 * Redirects a GET or HEAD for `/about/` to `/about`, before any loader runs.
 *
 * It reads the raw `request.url`, not the normalized `url` argument: a
 * client-side data request for `/about/` arrives as `/about/_.data`, which must
 * pass, because a fetcher that receives a redirect navigates the whole page.
 */
export const trailingSlashMiddleware: MiddlewareFunction<Response> = async (
  {request},
  next
) => {
  const {pathname, search} = new URL(request.url);

  if (
    (request.method === 'GET' || request.method === 'HEAD') &&
    pathname !== '/' &&
    pathname.endsWith('/')
  ) {
    // Undefined for a path a browser would read as another host, such as
    // `//example.com`, which is served as it is.
    const location = resolveLocalRedirect(pathname.slice(0, -1) + search);

    if (location) return redirect(location, 301);
  }

  return next();
};
