import {useEffect} from 'react';
import {useTranslation} from 'react-i18next';
import {
  useHref,
  useLocation,
  useMatches,
  useNavigation,
  useRevalidator,
} from 'react-router';
import {setKeptPage} from '~/middleware/keep-page';
import {createErrorMessage} from '~/utils/notify';

// Each has its own toast: a form can fail to send and the page after it to load.
const loadFailed = createErrorMessage();
const sendFailed = createErrorMessage();

/** Tells `keepPageMiddleware` what is on screen. Call it once, from the root. */
export const useKeepPage = (): void => {
  const {t} = useTranslation('errors');
  const {hash, pathname, search} = useLocation();
  const matches = useMatches();
  const {revalidate} = useRevalidator();
  const pathnameHref = useHref(pathname);
  const {location: pending} = useNavigation();
  // Unlike `useLocation`'s, this path keeps the `basename`, so `useHref` would
  // add it twice.
  const pendingHref = pending && `${pending.pathname}${pending.search}`;

  useEffect(() => {
    setKeptPage({
      href: `${pathnameHref}${search}`,
      loaderData: Object.fromEntries(
        matches.map(({id, loaderData}) => [id, loaderData])
      ),
      loadFailed: {
        close: loadFailed.close,
        show: () => {
          loadFailed.show({
            actionProps: {
              children: t('tryAgain'),
              onClick: () => {
                void revalidate();
              },
            },
            title: t('dataNotLoaded'),
          });
        },
      },
      pathname: pathnameHref,
      pendingHref,
      sendFailed: {
        close: sendFailed.close,
        show: () => {
          sendFailed.show({title: t('sendNotConfirmed')});
        },
      },
      url: `${pathname}${search}${hash}`,
    });

    return () => {
      setKeptPage(undefined);
    };
  }, [
    hash,
    matches,
    pathname,
    pathnameHref,
    pendingHref,
    revalidate,
    search,
    t,
  ]);
};
