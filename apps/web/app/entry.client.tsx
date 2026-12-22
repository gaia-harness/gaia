import {startTransition, StrictMode} from 'react';
import type {RootOptions} from 'react-dom/client';
import type {ClientOnErrorFunction} from 'react-router';
import {hydrateRoot} from 'react-dom/client';
import {I18nextProvider, initReactI18next} from 'react-i18next';
import {isRouteErrorResponse} from 'react-router';
import {HydratedRouter} from 'react-router/dom';
import i18next from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import i18n, {DEFAULT_LOCALE} from './i18n';

const prepareApp = async () => {
  if (import.meta.env.DEV && window.process.env.MSW_ENABLED === true) {
    const [{network}, {default: handlers}] = await Promise.all([
      import('virtual:msw'),
      // A seed-enabled dev server answers from its own store, so the page
      // shares the records a Given builder seeded instead of holding a second
      // store of its own.
      import.meta.env.GAIA_MSW_SEED ?
        import('../test/msw-seed/forward-handler')
      : import('../test/mocks'),
    ]);

    network.configure({
      handlers,
      onUnhandledFrame: 'bypass',
    });
    await network.enable();
  }
};

// React Router and React both report a rejected `<Await>` with no
// `errorElement`, in either order, so each skips what the other already printed.
const printedErrors = new Map<unknown, 'react' | 'router'>();

const printOnce = (
  reporter: 'react' | 'router',
  error: unknown,
  ...details: unknown[]
): void => {
  if ((printedErrors.get(error) ?? reporter) !== reporter) {
    printedErrors.delete(error);

    return;
  }

  printedErrors.set(error, reporter);
  // eslint-disable-next-line no-console -- the browser console is the only place this error shows
  console.error(error, ...details);
};

// The production error page hides a browser error. `logCaughtError` logs the ones
// thrown while rendering (those carry `errorInfo`), so the rest are logged here.
const logBrowserError: ClientOnErrorFunction = (error, {errorInfo}) => {
  if (!errorInfo && !isRouteErrorResponse(error)) printOnce('router', error);
};

// Replaces React's own logging of an error a boundary caught.
const logCaughtError: RootOptions['onCaughtError'] = (
  error,
  {componentStack}
) => printOnce('react', error, componentStack);

const hydrate = async () => {
  await i18next
    .use(initReactI18next)
    .use(LanguageDetector)
    .init({
      ...i18n,
      detection: {
        caches: [],
        order: ['htmlTag'],
      },
      ns: Object.keys(i18n.resources[DEFAULT_LOCALE]),
    });

  await prepareApp().then(() => {
    // The react-perf capture harness sets this global (via addInitScript, before
    // hydration) to opt out of StrictMode for honest, non-doubled render
    // timings; everything else keeps StrictMode on.
    // eslint-disable-next-line no-underscore-dangle -- global injected by the react-perf capture harness
    const isStrictModeDisabled = window.__PERF_NO_STRICT;
    startTransition(() => {
      hydrateRoot(
        document,
        <I18nextProvider i18n={i18next}>
          {isStrictModeDisabled ?
            <HydratedRouter onError={logBrowserError} />
          : <StrictMode>
              <HydratedRouter onError={logBrowserError} />
            </StrictMode>
          }
        </I18nextProvider>,
        {onCaughtError: logCaughtError}
      );
    });
  });
};

await hydrate();
