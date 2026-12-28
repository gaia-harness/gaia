import {
  createMemoryRouter,
  Outlet,
  RouterProvider,
  useNavigation,
} from 'react-router';
import {http, HttpResponse} from 'msw';
import {expect, waitFor} from 'storybook/test';
import preview from '#.storybook/preview';
import {ACTION_PATHS} from '~/action-paths';
import {useTrackSubmission} from '~/hooks/use-save-preference';
import {DEFAULT_LOCALE} from '~/i18n';
import LanguageSelect from '..';

const OTHER_LANGUAGE = (DEFAULT_LOCALE as string) === 'ja' ? 'en' : 'ja';

// Long enough for the component's effects to see a navigation after it paints.
const SETTLE_MILLISECONDS = 50;

const settle = async () =>
  new Promise((resolve) => {
    setTimeout(resolve, SETTLE_MILLISECONDS);
  });

const Page = () => (
  <>
    <LanguageSelect languages={[DEFAULT_LOCALE, OTHER_LANGUAGE]} />
    <output>{useNavigation().state}</output>
  </>
);

/** Stays mounted across pages, as the app's root does. */
const Layout = () => {
  useTrackSubmission();

  return <Outlet />;
};

type Setup = {
  initialEntries: (
    string | {pathname: string; search: string; state: unknown}
  )[];
  /** The path whose first load never ends. */
  slowPath?: string;
};

/**
 * `stubs.reactRouter` takes no `basename`, history entries or their state, so
 * these stories build their own router.
 */
const createStoryRouter = ({initialEntries, slowPath}: Setup) => {
  const loadedUrls: string[] = [];
  let isHeld = false;

  const loader = async ({request}: {request: Request}) => {
    const {pathname, search} = new URL(request.url);
    loadedUrls.push(`${pathname}${search}`);

    if (!isHeld && slowPath && pathname === slowPath) {
      isHeld = true;
      await new Promise(() => {});
    }

    return null;
  };

  const actionGate = new EventTarget();
  const actionAnswered = new Promise((resolve) => {
    actionGate.addEventListener('answer', resolve, {once: true});
  });
  const answerAction = () => actionGate.dispatchEvent(new Event('answer'));

  const action = async () => {
    await actionAnswered;

    return 'submitted';
  };

  const router = createMemoryRouter(
    [
      {
        children: [
          {Component: Page, loader, path: '/'},
          {Component: Page, loader, path: '/about'},
          {action, Component: () => <p>Other page</p>, loader, path: '/other'},
        ],
        Component: Layout,
      },
    ],
    {
      basename: '/base',
      // The entry the story starts on is already loaded.
      hydrationData: {loaderData: {'0-0': null, '0-1': null, '0-2': null}},
      initialEntries: initialEntries as string[],
      initialIndex: initialEntries.length - 1,
    }
  );

  const saveGate = new EventTarget();
  const saveAnswered = new Promise((resolve) => {
    saveGate.addEventListener('answer', resolve, {once: true});
  });
  const answerSave = () => saveGate.dispatchEvent(new Event('answer'));

  return {answerAction, answerSave, loadedUrls, router, saveAnswered};
};

const meta = preview.type<{args: Setup}>().meta({
  beforeEach: ({loaded, msw}) => {
    const {saveAnswered} = loaded as ReturnType<typeof createStoryRouter>;

    msw.use(
      http.post(`/base${ACTION_PATHS.setLanguage}`, async () => {
        await saveAnswered;

        return new HttpResponse(null, {
          headers: {location: '/base/'},
          status: 302,
        });
      })
    );
  },
  loaders: [({args}) => createStoryRouter(args)],
  parameters: {
    // Keeps Storybook from printing the rendered props as source: the router is
    // cyclic, and that overflows the stack in a built Storybook, not in Vitest.
    docs: {source: {type: 'code'}},
    wrap: 'p-4',
  },
  render: (_, {loaded}) => (
    <RouterProvider
      router={(loaded as ReturnType<typeof createStoryRouter>).router}
    />
  ),
  title: 'Components/LanguageSelect/Router',
});

export const PendingPage = meta.story({
  args: {initialEntries: ['/base/?lng=en'], slowPath: '/base/about'},
});

PendingPage.test(
  'loads a pending page without the URL language under a basename',
  async ({canvas, loaded, userEvent}) => {
    const {answerSave, loadedUrls, router} = loaded as ReturnType<
      typeof createStoryRouter
    >;

    await userEvent.selectOptions(
      await canvas.findByRole('combobox'),
      OTHER_LANGUAGE
    );
    void router.navigate('/about?lng=en');
    await canvas.findByText('loading');
    await settle();
    answerSave();

    await waitFor(async () => {
      await expect(loadedUrls).toEqual(['/base/about?lng=en', '/base/about']);
    });
  }
);

export const LeftForPageWithoutSelect = meta.story({
  args: {initialEntries: ['/base/?lng=en']},
});

LeftForPageWithoutSelect.test(
  'loads the page the user moved to without the URL language',
  async ({canvas, loaded, userEvent}) => {
    const {answerSave, loadedUrls, router} = loaded as ReturnType<
      typeof createStoryRouter
    >;
    const address = window.location.href;

    await userEvent.selectOptions(
      await canvas.findByRole('combobox'),
      OTHER_LANGUAGE
    );
    await router.navigate('/other?lng=en');
    await canvas.findByText('Other page');
    // A browser's address follows the page; a memory router's does not.
    window.history.replaceState(window.history.state, '', '/base/other?lng=en');

    try {
      answerSave();

      await waitFor(async () => {
        await expect(loadedUrls).toEqual(['/base/other?lng=en', '/base/other']);
      });
    } finally {
      window.history.replaceState(window.history.state, '', address);
    }
  }
);

export const SubmittingOnNextPage = meta.story({
  args: {initialEntries: ['/base/?lng=en']},
});

SubmittingOnNextPage.test(
  'lets a form submitted on the next page finish',
  async ({canvas, loaded, userEvent}) => {
    const {answerAction, answerSave, router} = loaded as ReturnType<
      typeof createStoryRouter
    >;
    const address = window.location.href;

    await userEvent.selectOptions(
      await canvas.findByRole('combobox'),
      OTHER_LANGUAGE
    );
    await router.navigate('/other?lng=en');
    await canvas.findByText('Other page');
    // A browser's address follows the page; a memory router's does not.
    window.history.replaceState(window.history.state, '', '/base/other?lng=en');

    try {
      void router.navigate('/other?lng=en', {
        formData: new FormData(),
        formMethod: 'post',
      });
      await waitFor(async () => {
        await expect(router.state.navigation.state).toBe('submitting');
      });
      await settle();
      answerSave();

      await waitFor(async () => {
        await expect(router.state.revalidation).toBe('loading');
      });
      answerAction();

      await waitFor(async () => {
        await expect(router.state.navigation.state).toBe('idle');
      });
      await expect(Object.values(router.state.actionData ?? {})).toEqual([
        'submitted',
      ]);
    } finally {
      window.history.replaceState(window.history.state, '', address);
    }
  }
);

export const HistoryState = meta.story({
  args: {
    initialEntries: [
      {pathname: '/base/', search: '?lng=en', state: {from: '/cart'}},
    ],
  },
});

HistoryState.test(
  'keeps the history state when it drops the URL language',
  async ({canvas, loaded, userEvent}) => {
    const {answerSave, router} = loaded as ReturnType<typeof createStoryRouter>;

    await userEvent.selectOptions(
      await canvas.findByRole('combobox'),
      OTHER_LANGUAGE
    );
    answerSave();

    await waitFor(async () => {
      await expect(router.state.location.search).toBe('');
    });
    await expect(router.state.location.state).toEqual({from: '/cart'});
  }
);

export const BackToRoot = meta.story({
  args: {
    initialEntries: ['/base/?lng=en', '/base/about'],
    slowPath: '/base/',
  },
});

BackToRoot.test(
  'replaces the entry and keeps forward history on the way back to the root',
  async ({canvas, loaded, userEvent}) => {
    const {answerSave, router} = loaded as ReturnType<typeof createStoryRouter>;
    const select = await canvas.findByRole('combobox');
    const address = window.location.href;

    await userEvent.selectOptions(select, OTHER_LANGUAGE);
    // A browser changes the address before the page loads; a memory router
    // does not.
    window.history.replaceState(window.history.state, '', '/base/?lng=en');

    try {
      void router.navigate(-1);
      await canvas.findByText('loading');
      await settle();
      answerSave();

      // The entry being left has no `?lng` either, so wait for the root.
      await waitFor(async () => {
        await expect(router.state.location.pathname).toMatch(/^\/base\/?$/);
        await expect(router.state.location.search).toBe('');
        await expect(router.state.navigation.state).toBe('idle');
      });
    } finally {
      window.history.replaceState(window.history.state, '', address);
    }

    await router.navigate(1);
    await expect(router.state.location.pathname).toBe('/base/about');
  }
);
