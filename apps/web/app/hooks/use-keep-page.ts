import {useEffect} from 'react';
import {useTranslation} from 'react-i18next';
import {useHref, useLocation, useMatches, useRevalidator} from 'react-router';
// eslint-disable-next-line import-x/no-restricted-paths -- these messages need an action and a close callback, which `notify` does not take
import {toast} from '~/components/ui/toast';
import {forgetFailedLoads, setKeptPage} from '~/middleware/keep-page';

type ToastOptions = Parameters<typeof toast.add>[0];

const createMessage = (name: string) => {
  let count = 0;
  let openId: string | undefined;

  return {
    close: () => {
      if (openId !== undefined) toast.close(openId);
    },
    show: (options: ToastOptions) => {
      if (openId === undefined) {
        // A new id each time: a reused one can keep the closed toast's element.
        count += 1;
        openId = `${name}-${count}`;
      }

      toast.add({
        ...options,
        id: openId,
        onClose: () => {
          openId = undefined;
        },
        // The page on screen is out of date for as long as the message is true.
        timeout: 0,
        type: 'error',
      });
    },
  };
};

// Each has its own toast: a form can fail to send and the page after it to load.
const loadFailed = createMessage('load-failed');
const sendFailed = createMessage('send-failed');

/** Tells `keepPageMiddleware` what is on screen. Call it once, from the root. */
export const useKeepPage = (): void => {
  const {t} = useTranslation('errors');
  const {hash, pathname, search} = useLocation();
  const matches = useMatches();
  const {revalidate} = useRevalidator();
  const pathnameHref = useHref(pathname);

  useEffect(() => {
    setKeptPage({
      href: `${pathnameHref}${search}`,
      loaderData: new Map(matches.map(({id, loaderData}) => [id, loaderData])),
      loadFailed: {
        close: loadFailed.close,
        show: () => {
          loadFailed.show({
            actionProps: {
              children: t('tryAgain'),
              onClick: () => {
                forgetFailedLoads();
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
          sendFailed.show({title: t('notSent')});
        },
      },
      url: `${pathname}${search}${hash}`,
    });

    return () => {
      setKeptPage(undefined);
    };
  }, [hash, matches, pathname, pathnameHref, revalidate, search, t]);
};
