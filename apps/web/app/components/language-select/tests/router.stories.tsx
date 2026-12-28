import {
  createMemoryRouter,
  Outlet,
  RouterProvider,
  ScrollRestoration,
  useNavigation,
} from 'react-router';
import {http, HttpResponse} from 'msw';
import {expect, waitFor} from 'storybook/test';
import preview from '#.storybook/preview';
import {ACTION_PATHS} from '~/action-paths';
import {useKeepScroll} from '~/hooks/use-keep-scroll';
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

/** The page with the select, tall enough to scroll away from its anchor. */
const TallPage = () => (
  <>
    <div className="h-96" />
    <Page />
    <div className="h-screen" />
    <div id="pricing">Pricing</div>
    <div className="h-screen" />
  </>
);

/** A page without the select, tall enough to scroll away from its anchor. */
const OtherPage = () => (
  <>
    <p>Other page</p>
    <div className="h-screen" />
    <div id="pricing">Pricing</div>
    <div className="h-screen" />
  </>
);

/** Stays mounted across pages, as the app's root does. */
const Layout = () => {
  useKeepScroll();
  useTrackSubmission();

  return (
    <>
      <Outlet />
      <ScrollRestoration />
    </>
  );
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
          {action, Component: OtherPage, loader, path: '/other'},
          {Component: TallPage, loader, path: '/tall'},
        ],
        Component: Layout,
      },
    ],
    {
      basename: '/base',
      // The entry the story starts on is already loaded.
      hydrationData: {
        loaderData: {'0-0': null, '0-1': null, '0-2': null, '0-3': null},
      },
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

export const LeftWithAPagePending = meta.story({
  args: {initialEntries: ['/base/?lng=en'], slowPath: '/base/about'},
});

LeftWithAPagePending.test(
  'loads the pending page without the URL language after the select is gone',
  async ({canvas, loaded, userEvent}) => {
    const {answerSave, loadedUrls, router} = loaded as ReturnType<
      typeof createStoryRouter
    >;
    const address = window.location.href;

    await userEvent.selectOptions(
      await canvas.findByRole('combobox'),
      OTHER_LANGUAGE
    );
    await router.navigate('/other');
    await canvas.findByText('Other page');
    // A browser's address follows the page; a memory router's does not.
    window.history.replaceState(window.history.state, '', '/base/other');

    try {
      void router.navigate('/about?lng=en');
      await waitFor(async () => {
        await expect(router.state.navigation.state).toBe('loading');
      });
      await settle();
      answerSave();

      await waitFor(async () => {
        await expect(loadedUrls).toEqual([
          '/base/other',
          '/base/about?lng=en',
          '/base/about',
        ]);
      });
    } finally {
      window.history.replaceState(window.history.state, '', address);
    }
  }
);

export const ScrolledWithHash = meta.story({
  args: {initialEntries: ['/base/tall?lng=en#pricing']},
});

ScrolledWithHash.test(
  'stays where the user scrolled when the URL carries a hash',
  async ({canvas, loaded, userEvent}) => {
    const {answerSave, loadedUrls} = loaded as ReturnType<
      typeof createStoryRouter
    >;
    const select = await canvas.findByRole('combobox');

    window.scrollTo(0, 100);
    await userEvent.selectOptions(select, OTHER_LANGUAGE);
    answerSave();

    await waitFor(async () => {
      await expect(loadedUrls).toHaveLength(1);
    });
    await settle();
    await expect(window.scrollY).toBe(100);
  }
);

export const LeftForAnchor = meta.story({
  args: {initialEntries: ['/base/?lng=en']},
});

LeftForAnchor.test(
  'stays where the user scrolled on a later page whose URL carries a hash',
  async ({canvas, loaded, userEvent}) => {
    const {answerSave, router} = loaded as ReturnType<typeof createStoryRouter>;
    const address = window.location.href;

    await userEvent.selectOptions(
      await canvas.findByRole('combobox'),
      OTHER_LANGUAGE
    );
    await router.navigate('/other?lng=en#pricing');
    await canvas.findByText('Other page');
    // A browser's address follows the page; a memory router's does not.
    window.history.replaceState(
      window.history.state,
      '',
      '/base/other?lng=en#pricing'
    );

    try {
      // The navigation first scrolls to the hash.
      await settle();
      window.scrollTo(0, 100);
      answerSave();

      await waitFor(async () => {
        await expect(router.state.location.search).toBe('');
      });
      await settle();
      await expect(window.scrollY).toBe(100);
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
