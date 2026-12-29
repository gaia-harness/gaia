import {useEffect} from 'react';
import {Link, PrefetchPageLinks, useHref} from 'react-router';
import {canUseDOM} from '~/utils/dom';

type PrepareFetcherProps = {
  /** What the fetcher loads or posts to, such as `/resources/search`. */
  path: string;
};

const MARKER = 'prepare-fetcher';

const canPrepare = (): boolean => {
  // Some Node versions have a `sessionStorage` too, shared by every request.
  if (!canUseDOM) return false;

  try {
    if (sessionStorage.getItem(MARKER) !== null) return false;

    sessionStorage.setItem(MARKER, '');
    sessionStorage.removeItem(MARKER);

    return true;
  } catch {
    return false;
  }
};

// React Router reloads the page when a route's code cannot load, so code that
// never loads would reload it without end. The marker outlives the reload and
// stops every later attempt in the tab. It is not kept per path: the addresses
// of a route with a param share one code file, and each would reload again.
const markFailedDownload = (): void => {
  for (const {href} of document.querySelectorAll<HTMLLinkElement>(
    'link[data-prepare-fetcher]:not([as])'
  )) {
    // Joins the download React Router has already started. React Router does not
    // start the code of a `clientLoader` or `clientAction` that the build split
    // off.
    import(/* @vite-ignore */ href).catch(() => {
      try {
        sessionStorage.setItem(MARKER, '');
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
const PrepareFetcher = ({path}: PrepareFetcherProps) => {
  // `useHref` renders this again once the route is found. The compiler would
  // then reuse the `PrefetchPageLinks` below, which had found no route.
  'use no memo';

  const page = useHref(path);

  // No dependencies: the tags come with a later render.
  useEffect(markFailedDownload);

  // `PrefetchPageLinks` imports the code itself. Its tags would also request the
  // data, running the route's and the root's loaders on every page view, and an
  // empty `rel` turns them off. React Router documents `rel`; its type omits it.
  const tagProps = {'data-prepare-fetcher': '', rel: ''};

  return (
    <>
      {/* React Router looks up the route of every link on the page. */}
      <Link hidden={true} rel="nofollow" to={path} />
      {canPrepare() && <PrefetchPageLinks page={page} {...tagProps} />}
    </>
  );
};

export default PrepareFetcher;
