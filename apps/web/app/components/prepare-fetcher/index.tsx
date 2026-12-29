import {useEffect} from 'react';
import {Link, PrefetchPageLinks, useHref} from 'react-router';
import {canUseDOM} from '~/utils/dom';

type PrepareFetcherProps = {
  /** What the fetcher loads or posts to, such as `/resources/search`. */
  path: string;
  /**
   * The pattern of a route with a param, such as `/items/:id`. Its addresses
   * download the same code, so they share one failed-download marker.
   */
  routePattern?: string;
};

const canPrepare = (marker: string): boolean => {
  // Some Node versions have a `sessionStorage` too, shared by every request.
  if (!canUseDOM) return false;

  try {
    if (sessionStorage.getItem(marker) !== null) return false;

    sessionStorage.setItem(marker, '');
    sessionStorage.removeItem(marker);

    return true;
  } catch {
    return false;
  }
};

// React Router reloads the page when a route's code cannot load, so code that
// never loads would reload it without end. The marker outlives the reload and
// stops the next attempt.
const markFailedDownload = (marker: string): void => {
  for (const {href} of document.querySelectorAll<HTMLLinkElement>(
    `link[data-marker="${CSS.escape(marker)}"]:not([as])`
  )) {
    // Joins the download React Router has already started. It does not start the
    // code of a `clientLoader` or `clientAction` that the build split off.
    import(/* @vite-ignore */ href).catch(() => {
      try {
        sessionStorage.setItem(marker, '');
      } catch {
        // Storage filled up since `canPrepare`.
      }
    });
  }
};

/**
 * Finds a fetcher's route and downloads its code while the page is open. React
 * Router otherwise does both at the fetcher's first use, where no middleware
 * sees them fail, so a connection that fails there costs the user the page.
 */
const PrepareFetcher = ({path, routePattern}: PrepareFetcherProps) => {
  // `useHref` renders this again once the route is found. The compiler would
  // then reuse the `PrefetchPageLinks` below, which had found no route.
  'use no memo';

  const page = useHref(path);
  const marker = `prepare-fetcher:${routePattern ?? path}`;

  // No dependencies: the tags come with a later render.
  useEffect(() => markFailedDownload(marker));

  // `PrefetchPageLinks` imports the code itself. Its tags would also request the
  // data, running the route's and the root's loaders on every page view, and an
  // empty `rel` turns them off. React Router documents `rel`; its type omits it.
  const tagProps = {'data-marker': marker, rel: ''};

  return (
    <>
      {/* React Router looks up the route of every link on the page. */}
      <Link hidden={true} rel="nofollow" to={path} />
      {canPrepare(marker) && <PrefetchPageLinks page={page} {...tagProps} />}
    </>
  );
};

export default PrepareFetcher;
