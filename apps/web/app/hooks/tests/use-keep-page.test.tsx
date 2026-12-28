import {useState} from 'react';
import type {DataStrategyFunction, RouteObject} from 'react-router';
import {
  createMemoryRouter,
  data,
  Outlet,
  useFetcher,
  useLoaderData,
  useRouteError,
} from 'react-router';
import {RouterProvider} from 'react-router/dom';
import {describe, expect, onTestFinished, test, vi} from 'vitest';
import {render} from 'vitest-browser-react';
import RouteError from '~/components/errors/route-error';
import {Toaster} from '~/components/ui/toast';
import {useKeepPage} from '~/hooks/use-keep-page';
import {useKeepScroll} from '~/hooks/use-keep-scroll';
import {keepPageMiddleware} from '~/middleware/keep-page';

// No language is loaded here, so each text shows as its key.
const LOAD_FAILED = 'dataNotLoaded';
const SEND_FAILED = 'sendNotConfirmed';
const TRY_AGAIN = 'tryAgain';
const PAGE_FAILED = 'pageNotLoaded';
const PAGE_NOT_FOUND = 'pageNotFound';

const App = () => {
  const count = useFetcher<string>();
  useKeepPage();
  useKeepScroll();

  return (
    <>
      <header>Header</header>
      <button onClick={async () => count.load('/list')} type="button">
        Count
      </button>
      <p>{`Count: ${count.data ?? 'none'}`}</p>
      <Outlet />
      <Toaster />
    </>
  );
};

const List = () => {
  const more = useFetcher<string>();
  const other = useFetcher<string>();
  const save = useFetcher<string>();
  const loaded = useLoaderData<string>();
  const [items, setItems] = useState(['item 1']);
  const [lastItem, setLastItem] = useState<string>();

  if (more.data && more.data !== lastItem) {
    setLastItem(more.data);
    setItems([...items, more.data]);
  }

  return (
    <main>
      <h1>List</h1>
      <input aria-label="Draft" />
      <p>{`Loaded: ${loaded}`}</p>
      <p>{items.join(', ')}</p>
      <p>{`Save result: ${save.data ?? 'none'}`}</p>
      <button onClick={async () => more.load('/list?page=2')} type="button">
        More
      </button>
      <button onClick={async () => more.load('/list?page=3')} type="button">
        Skip ahead
      </button>
      <button onClick={async () => other.load('/list?page=9')} type="button">
        Other row
      </button>
      <p>{`Other row: ${other.data ?? 'none'}`}</p>
      <button
        onClick={async () => save.submit({}, {action: '/list', method: 'post'})}
        type="button"
      >
        Save
      </button>
    </main>
  );
};

// As in the app, whose own strategy hands the middleware fewer arguments than
// React Router's default one does.
const dataStrategy: DataStrategyFunction = async ({
  matches,
  runClientMiddleware,
}) =>
  runClientMiddleware(async () =>
    Object.fromEntries(
      await Promise.all(
        matches
          .filter((match) => match.shouldCallHandler())
          .map(
            async (match) => [match.route.id, await match.resolve()] as const
          )
      )
    )
  );

const LayoutError = () => <RouteError error={useRouteError()} />;

/** The app's middleware and hook on a real router, whose requests can fail. */
const renderApp = async (
  rootRoute: Pick<RouteObject, 'shouldRevalidate'> = {},
  initialEntry = '/list'
) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let isFailing = false;

  const answer = (result?: string) => async () => {
    // A request takes time. React Router's error page clears on a retry only
    // once it has rendered the retry under way, which an instant answer skips.
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });

    if (isFailing) throw new TypeError('Failed to fetch');

    return result;
  };
  const router = createMemoryRouter(
    [
      {
        children: [
          {
            children: [
              {
                action: answer('saved'),
                Component: List,
                loader: async ({url}) => {
                  const number = url.searchParams.get('page') ?? '1';
                  if (number === 'missing') throw data(null, {status: 404});

                  if (number === 'missing-error') {
                    throw data(new Error('No such list'), {status: 404});
                  }

                  return answer(`item ${number}`)();
                },
                path: 'list',
              },
              {action: answer('done'), path: 'elsewhere'},
              {
                // What React Router makes of a `clientAction` that throws after
                // its `serverAction()` was answered.
                action: () => {
                  throw data(new TypeError('Broken'), 200);
                },
                path: 'answered',
              },
              {
                action: () => {
                  throw data(new TypeError('Broken'), 422);
                },
                path: 'refused',
              },
              {
                Component: () => <input aria-label="Draft" />,
                loader: answer(),
                path: 'returns-nothing',
              },
              {
                action: answer('done'),
                Component: () => <h1>Other page</h1>,
                loader: answer('other'),
                path: 'other',
              },
            ],
            ErrorBoundary: LayoutError,
          },
        ],
        Component: App,
        ErrorBoundary: () => <h1>Bare error</h1>,
        id: 'root',
        loader: answer('root'),
        middleware: [keepPageMiddleware] as RouteObject['middleware'],
        ...rootRoute,
      },
    ],
    {dataStrategy, initialEntries: [initialEntry]}
  );
  const screen = await render(<RouterProvider router={router} />);
  // The messages belong to the app, not the page, so they outlive a test.
  onTestFinished(async () => {
    isFailing = false;
    await router.navigate('/other');
  });
  await screen.getByLabelText('Draft').fill('typed');

  return {
    router,
    screen,
    setFailing: (value: boolean) => {
      isFailing = value;
    },
  };
};

const formData = new FormData();

describe('a failed request', () => {
  test.each([
    {
      message: LOAD_FAILED,
      name: 'a search on the same page',
      options: undefined,
      search: '?page=2',
      to: '/list?page=2',
    },
    {
      message: SEND_FAILED,
      name: 'a form that posts to its own page',
      options: {formData, formMethod: 'post'} as const,
      to: '/list',
    },
    {
      message: SEND_FAILED,
      name: 'a form that posts to another address',
      options: {formData, formMethod: 'post'} as const,
      to: '/elsewhere',
    },
    {
      message: SEND_FAILED,
      name: 'a form whose action throws after the server answered',
      options: {formData, formMethod: 'post'} as const,
      to: '/answered',
    },
    {
      message: SEND_FAILED,
      name: 'a form whose action throws after the server refused it',
      options: {formData, formMethod: 'post'} as const,
      to: '/refused',
    },
    {
      from: '/list?edit=5',
      message: SEND_FAILED,
      name: 'a form that posts to its own path without the query',
      options: {formData, formMethod: 'post'} as const,
      search: '?edit=5',
      to: '/list',
    },
  ])(
    'keeps the page and what was typed: $name',
    async ({from = '/list', message, options, search = '', to}) => {
      const {router, screen, setFailing} = await renderApp({}, from);
      setFailing(true);

      await router.navigate(to, options);

      await expect.element(screen.getByText(message)).toBeVisible();
      await expect.element(screen.getByLabelText('Draft')).toHaveValue('typed');
      expect(router.state.location.pathname).toBe('/list');
      expect(router.state.location.search).toBe(search);
    }
  );

  test('keeps a page whose loader returns nothing', async () => {
    const {router, screen, setFailing} = await renderApp(
      {},
      '/returns-nothing'
    );
    setFailing(true);

    await router.navigate('/returns-nothing?page=2');

    await expect.element(screen.getByText(LOAD_FAILED)).toBeVisible();
    await expect.element(screen.getByLabelText('Draft')).toHaveValue('typed');
  });

  test.each([
    {
      message: PAGE_NOT_FOUND,
      name: 'without data',
      to: '/list?page=missing',
    },
    {
      // React Router hands the error page the `Error` alone, without its status.
      message: PAGE_FAILED,
      name: 'with an Error as its data',
      to: '/list?page=missing-error',
    },
  ])('is not a 404 that a loader throws: $name', async ({message, to}) => {
    const {router, screen} = await renderApp();

    await router.navigate(to);

    await expect.element(screen.getByText(message)).toBeVisible();
    await expect.element(screen.getByText(LOAD_FAILED)).not.toBeInTheDocument();
  });

  test('keeps the page when the root leaves itself out of a load', async () => {
    const {router, screen, setFailing} = await renderApp({
      shouldRevalidate: () => false,
    });
    setFailing(true);

    await router.navigate('/list?page=2');

    await expect.element(screen.getByText(LOAD_FAILED)).toBeVisible();
    await expect.element(screen.getByLabelText('Draft')).toHaveValue('typed');
    await router.navigate('/other');
    await expect.element(screen.getByText(PAGE_FAILED)).toBeVisible();
  });

  test('keeps a page with an encoded query when its reload after a post fails and the root leaves itself out', async () => {
    // The router asks this after a post is answered and before the page's reload.
    const afterPost = vi.fn();
    const {screen, setFailing} = await renderApp(
      {
        shouldRevalidate: () => {
          afterPost();

          return false;
        },
      },
      '/list?tags=a,b'
    );
    const save = screen.getByRole('button', {name: 'Save'});
    afterPost.mockImplementation(() => setFailing(true));

    await save.click();

    await expect.element(screen.getByText(LOAD_FAILED)).toBeVisible();
    await expect.element(screen.getByText('Loaded: item 1')).toBeVisible();
    await expect.element(screen.getByLabelText('Draft')).toHaveValue('typed');
  });

  test('shows the load error for a page a fetcher posted on, when the root leaves itself out', async () => {
    const {router, screen, setFailing} = await renderApp({
      shouldRevalidate: () => false,
    });
    await screen.getByRole('button', {name: 'Save'}).click();
    await expect.element(screen.getByText('Save result: saved')).toBeVisible();
    await router.navigate('/other');
    setFailing(true);

    await router.navigate('/list');

    await expect.element(screen.getByText(PAGE_FAILED)).toBeVisible();
  });

  test('closes the message about a post when a new page fails to load', async () => {
    const {router, screen, setFailing} = await renderApp();
    setFailing(true);
    await router.navigate('/list?page=2');
    await expect.element(screen.getByText(LOAD_FAILED)).toBeVisible();
    await router.navigate('/list', {formData, formMethod: 'post'});
    await expect.element(screen.getByText(SEND_FAILED)).toBeVisible();

    await router.navigate('/other');

    await expect.element(screen.getByText(PAGE_FAILED)).toBeVisible();
    await expect.element(screen.getByText(SEND_FAILED)).not.toBeInTheDocument();
    await expect.element(screen.getByText(LOAD_FAILED)).not.toBeInTheDocument();
  });

  test('keeps the message about a fetcher until it is tried again, across a search', async () => {
    const {router, screen, setFailing} = await renderApp();
    setFailing(true);
    await screen.getByRole('button', {name: 'More'}).click();
    const tryAgain = screen.getByRole('button', {name: TRY_AGAIN});
    await expect.element(tryAgain).toBeVisible();
    setFailing(false);

    await router.navigate('/list?page=3');

    // A message that closes stays in the page while it animates out.
    await new Promise((resolve) => {
      setTimeout(resolve, 1000);
    });
    await expect.element(screen.getByText(LOAD_FAILED)).toBeVisible();

    await tryAgain.click();

    await expect.element(screen.getByText(LOAD_FAILED)).not.toBeInTheDocument();
  });

  test('keeps the message about a fetcher when another one loads from its path', async () => {
    const {screen, setFailing} = await renderApp();
    setFailing(true);
    await screen.getByRole('button', {name: 'More'}).click();
    await expect.element(screen.getByText(LOAD_FAILED)).toBeVisible();
    setFailing(false);

    await screen.getByRole('button', {name: 'Other row'}).click();

    await expect.element(screen.getByText('Other row: item 9')).toBeVisible();
    await expect.element(screen.getByText(LOAD_FAILED)).toBeVisible();
  });

  test('closes the message about a fetcher once it loads from another address', async () => {
    const {screen, setFailing} = await renderApp();
    setFailing(true);
    await screen.getByRole('button', {name: 'More'}).click();
    await expect.element(screen.getByText(LOAD_FAILED)).toBeVisible();
    setFailing(false);

    await screen.getByRole('button', {name: 'Skip ahead'}).click();

    await expect.element(screen.getByText('item 1, item 3')).toBeVisible();
    await expect.element(screen.getByText(LOAD_FAILED)).not.toBeInTheDocument();
  });

  test('keeps a page when a fetcher loaded the address of the page before it', async () => {
    const {router, screen, setFailing} = await renderApp();
    await screen.getByRole('button', {name: 'Count'}).click();
    await expect.element(screen.getByText('Count: item 1')).toBeVisible();
    await router.navigate('/other');
    setFailing(true);
    await router.navigate('/other', {formData, formMethod: 'post'});
    await expect.element(screen.getByText(SEND_FAILED)).toBeVisible();
    setFailing(false);

    await router.revalidate();

    // A message that closes stays in the page while it animates out.
    await new Promise((resolve) => {
      setTimeout(resolve, 1000);
    });
    await expect.element(screen.getByText(SEND_FAILED)).toBeVisible();

    setFailing(true);
    await router.revalidate();

    await expect.element(screen.getByText(LOAD_FAILED)).toBeVisible();
    await expect
      .element(screen.getByRole('heading', {name: 'Other page'}))
      .toBeVisible();
  });

  test('shows the layout error page for a new page, which can be tried again', async () => {
    const {router, screen, setFailing} = await renderApp();
    setFailing(true);

    await router.navigate('/other');

    await expect.element(screen.getByText(PAGE_FAILED)).toBeVisible();
    await expect.element(screen.getByText('Header')).toBeVisible();

    setFailing(false);
    await screen.getByRole('button', {name: TRY_AGAIN}).click();

    await expect
      .element(screen.getByRole('heading', {name: 'Other page'}))
      .toBeVisible();
  });

  test('adds nothing to an endless list until it is tried again', async () => {
    const {screen, setFailing} = await renderApp();
    setFailing(true);

    await screen.getByRole('button', {name: 'More'}).click();

    const tryAgain = screen.getByRole('button', {name: TRY_AGAIN});
    await expect.element(tryAgain).toBeVisible();
    await expect
      .element(screen.getByText('item 1', {exact: true}))
      .toBeVisible();

    setFailing(false);
    await tryAgain.click();

    await expect.element(screen.getByText('item 1, item 2')).toBeVisible();
    await expect.element(screen.getByText(LOAD_FAILED)).not.toBeInTheDocument();
  });

  test('never leaves an earlier success as the result of a failed post', async () => {
    const {screen, setFailing} = await renderApp();
    const save = screen.getByRole('button', {name: 'Save'});
    await save.click();
    await expect.element(screen.getByText('Save result: saved')).toBeVisible();
    setFailing(true);

    await save.click();

    await expect.element(screen.getByText(SEND_FAILED)).toBeVisible();
    await expect.element(screen.getByText('Save result: none')).toBeVisible();
  });
});

test('closes a message once what failed has loaded', async () => {
  const {router, screen, setFailing} = await renderApp();
  setFailing(true);
  await router.navigate('/list?page=2');
  await expect.element(screen.getByText(LOAD_FAILED)).toBeVisible();
  setFailing(false);

  await router.revalidate();

  await expect.element(screen.getByText(LOAD_FAILED)).not.toBeInTheDocument();
});
