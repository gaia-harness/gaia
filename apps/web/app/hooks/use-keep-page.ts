import {use, useEffect} from 'react';
import {useTranslation} from 'react-i18next';
import {
  UNSAFE_DataRouterDataContext as DataRouterDataContext,
  useHref,
  useLocation,
  useRevalidator,
} from 'react-router';
import {forgetFetcherFailures, setKeptPage} from '~/middleware/keep-page';
import {createErrorMessage} from '~/utils/notify';

// Each has its own toast: a form can fail to send and the page after it to load.
const loadFailed = createErrorMessage();
const sendFailed = createErrorMessage();

/** Tells `keepPageMiddleware` what is on screen. Call it once, from the root. */
export const useKeepPage = (): void => {
  const {t} = useTranslation('errors');
  const {hash, pathname, search} = useLocation();
  // Not `useMatches`: it gives `undefined` both for a loader that failed and for
  // one that returned nothing.
  const loaderData = use(DataRouterDataContext)?.loaderData;
  const {revalidate} = useRevalidator();
  const pathnameHref = useHref(pathname);

  useEffect(() => {
    setKeptPage({
      href: `${pathnameHref}${search}`,
      loaderData: loaderData ?? {},
      loadFailed: {
        close: loadFailed.close,
        show: () => {
          loadFailed.show({
            actionProps: {
              children: t('tryAgain'),
              onClick: () => {
                forgetFetcherFailures();
                void revalidate();
              },
            },
            title: t('dataNotLoaded'),
          });
        },
      },
      pathname: pathnameHref,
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
  }, [hash, loaderData, pathname, pathnameHref, revalidate, search, t]);
};
