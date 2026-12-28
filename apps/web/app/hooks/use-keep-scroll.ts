import {useEffect, useLayoutEffect} from 'react';
import {useLocation} from 'react-router';

let scrollToKeep: undefined | {top?: number; url: string};

// Not inline in the effect: the React Compiler reads a module variable again at
// each use, so a copy taken there reads as already cleared.
const takeScrollToKeep = () => {
  const kept = scrollToKeep;
  scrollToKeep = undefined;

  return kept;
};

/** Keeps the scroll position when the router next renders, if it renders `url`. */
export const keepScroll = (url: string): void => {
  scrollToKeep = {url};
};

/** Makes `keepScroll` work. Call it once, from the root. */
export const useKeepScroll = (): void => {
  const location = useLocation();

  // The cleanup runs just before the router scrolls, so what the user scrolled
  // while `url` was loading counts.
  useLayoutEffect(
    () => () => {
      if (scrollToKeep) scrollToKeep.top = window.scrollY;
    },
    [location]
  );

  // The router scrolls to a `#hash` target even under `preventScrollReset`. It
  // does so in a layout effect, so this passive effect runs after it.
  useEffect(() => {
    const kept = takeScrollToKeep();

    if (
      kept?.url === `${location.pathname}${location.search}${location.hash}`
    ) {
      window.scrollTo(0, kept.top ?? 0);
    }
  }, [location]);
};
