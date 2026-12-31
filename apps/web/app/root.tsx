import {useEffect} from 'react';
import {useTranslation} from 'react-i18next';
import {data, Outlet, useLoaderData} from 'react-router';
import {getToast} from 'remix-toast';
import Document from '~/components/document';
import RootErrorBoundary from '~/components/errors/root-error-boundary';
import {Toaster} from '~/components/ui/toast';
import {useKeepPage} from '~/hooks/use-keep-page';
import {useKeepScroll} from '~/hooks/use-keep-scroll';
import {useTrackSubmission} from '~/hooks/use-save-preference';
import {getLanguage, i18nextMiddleware} from '~/middleware/i18next';
import {keepPageMiddleware} from '~/middleware/keep-page';
import {sameOriginMiddleware} from '~/middleware/same-origin.server';
import {trailingSlashMiddleware} from '~/middleware/trailing-slash';
import {languageCookie} from '~/sessions.server/language';
import State from '~/state';
import {isProductionHost} from '~/utils/http.server';
import {useNonce} from '~/utils/nonce';
import {notify} from '~/utils/notify';
import {getTheme} from '~/utils/theme.server';
import type {Route} from './+types/root';
import {envClient} from './env.server';
import './styles/tailwind.css';

export const middleware = [
  sameOriginMiddleware,
  trailingSlashMiddleware,
  i18nextMiddleware,
];

export const clientMiddleware = [keepPageMiddleware];

export const loader = async ({context, request, url}: Route.LoaderArgs) => {
  const isProduction = isProductionHost(request);

  const language = getLanguage(context);

  const {headers, toast} = await getToast(request);

  // Only on a change: a load sent before a language save, answering after it,
  // would otherwise put the old language back.
  const storedLanguage: unknown = await languageCookie.parse(
    request.headers.get('Cookie')
  );

  if (storedLanguage !== language) {
    headers.append('Set-Cookie', await languageCookie.serialize(language));
  }

  headers.set('Vary', 'Cookie');

  return data(
    {
      ENV: envClient,
      language,
      noIndex: !isProduction,
      // url is RR's normalized arg, not new URL(request.url): v8_passThroughRequests
      // leaves .data and ?index/?_routes params on request.url for data requests.
      requestInfo: {
        origin: url.origin,
        path: url.pathname,
        userPreferences: {theme: getTheme(request)},
      },
      toast,
    },
    {headers}
  );
};

const App = () => {
  const loaderData = useLoaderData<typeof loader>();
  const {i18n} = useTranslation();
  const nonce = useNonce();

  const {ENV, language, noIndex, toast} = loaderData;

  useKeepPage();
  useKeepScroll();
  useTrackSubmission();

  useEffect(() => {
    void i18n.changeLanguage(language);
  }, [i18n, language]);

  useEffect(() => {
    if (toast) {
      notify[toast.type](toast);
    }
  }, [toast]);

  // Escape `<` so a `</script>` in env values cannot break out of the inline
  // script. Hoisted to a variable to avoid a nested template literal.
  const serializedEnvironment = JSON.stringify({env: ENV}).replaceAll(
    '<',
    String.raw`\u003c`
  );

  return (
    <Document
      dir={i18n.dir(i18n.language)}
      lang={i18n.language}
      noIndex={noIndex}
    >
      <script
        dangerouslySetInnerHTML={{
          __html: `window.process = ${serializedEnvironment}`,
        }}
        nonce={nonce}
        // The client renders an empty nonce; see the nonce contract in
        // Document.
        suppressHydrationWarning={true}
      />
      <Outlet />
      <Toaster />
    </Document>
  );
};

const AppWithState = () => (
  <State>
    <App />
  </State>
);

export default AppWithState;

export const ErrorBoundary = RootErrorBoundary;
