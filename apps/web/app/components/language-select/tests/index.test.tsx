import {I18nextProvider, initReactI18next} from 'react-i18next';
import {createMemoryRouter, RouterProvider, useNavigation} from 'react-router';
import i18next from 'i18next';
import {afterEach, expect, test, vi} from 'vitest';
import {render} from 'vitest-browser-react';
import LanguageSelect from '..';

const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  resources: {en: {translation: {language: 'Language'}}},
});

afterEach(() => {
  vi.restoreAllMocks();
});

const Page = () => (
  <>
    <LanguageSelect languages={['en', 'ja']} />
    <output>{useNavigation().state}</output>
  </>
);

// A story's router takes no `basename`, so these build their own.
const renderSelect = async (initialEntry: string | {state: unknown}) => {
  const loadedUrls: string[] = [];

  let resolveSave: ((response: Response) => void) | undefined;
  const saved = new Promise<Response>((resolve) => {
    resolveSave = resolve;
  });
  vi.spyOn(window, 'fetch').mockReturnValue(saved);

  const router = createMemoryRouter(
    [
      {
        Component: Page,
        path: '/',
      },
      {
        Component: Page,
        loader: async ({request}) => {
          loadedUrls.push(
            new URL(request.url).pathname + new URL(request.url).search
          );

          // The first load is the slow page the save ends during.
          if (loadedUrls.length === 1) await new Promise(() => {});

          return null;
        },
        path: '/about',
      },
    ],
    {basename: '/base', initialEntries: [initialEntry as string]}
  );
  const screen = await render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>
  );

  return {
    answerSave: () => {
      // The action answers a saved language with a redirect.
      resolveSave?.({type: 'opaqueredirect'} as Response);
    },
    loadedUrls,
    router,
    screen,
    select: screen.getByRole('combobox', {name: 'Language'}),
  };
};

test('loads a pending page without the URL language under a basename', async () => {
  const {answerSave, loadedUrls, router, screen, select} =
    await renderSelect('/base/?lng=en');

  await select.selectOptions('ja');
  void router.navigate('/about?lng=en');
  // The component must have seen the navigation before the save ends.
  await expect.element(screen.getByText('loading')).toBeInTheDocument();
  // Its effects run after that paint.
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
  answerSave();

  await vi.waitFor(() => {
    expect(loadedUrls).toEqual(['/base/about?lng=en', '/base/about']);
  });
});

test('keeps the history state when it drops the URL language', async () => {
  const {answerSave, router, select} = await renderSelect({
    pathname: '/base/',
    search: '?lng=en',
    state: {from: '/cart'},
  } as unknown as {state: unknown});

  await select.selectOptions('ja');
  answerSave();

  await vi.waitFor(() => {
    expect(router.state.location.search).toBe('');
  });
  expect(router.state.location.state).toEqual({from: '/cart'});
});
