import {useState} from 'react';
import type {RouteObject} from 'react-router';
import {createMemoryRouter, Outlet, useFetcher} from 'react-router';
import {RouterProvider} from 'react-router/dom';
import {describe, expect, onTestFinished, test, vi} from 'vitest';
import {render} from 'vitest-browser-react';
import {Toaster} from '~/components/ui/toast';
import {useKeepPage} from '~/hooks/use-keep-page';
import {useTrackSubmission} from '~/hooks/use-save-preference';
import {keepPageMiddleware} from '~/middleware/keep-page';

// No language is loaded here, so each text shows as its key.
const LOAD_FAILED = 'dataNotLoaded';
const SEND_FAILED = 'notSent';
const TRY_AGAIN = 'tryAgain';

const App = () => {
  useKeepPage();
  useTrackSubmission();

  return (
    <>
      <header>Header</header>
      <Outlet />
      <Toaster />
    </>
  );
};

const List = () => {
  const more = useFetcher<string>();
  const save = useFetcher<string>();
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
      <p>{items.join(', ')}</p>
      <p>{`Save result: ${save.data ?? 'none'}`}</p>
      <button onClick={async () => more.load('/list?page=2')} type="button">
        More
      </button>
      <button
        onClick={async () => save.submit({}, {action: '/list', method: 'post'})}
        type="button"
      >
        Save
      </button>
    </main>
  );
};

/** The app's middleware and hook on a real router, whose requests can fail. */
const renderApp = async (
  rootRoute: Pick<RouteObject, 'shouldRevalidate'> = {}
) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let isFailing = false;

  const answer = (result: string) => async () => {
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
                loader: async ({url}) =>
                  answer(`item ${url.searchParams.get('page') ?? '1'}`)(),
                path: 'list',
              },
              {action: answer('done'), path: 'elsewhere'},
              {
                Component: () => <h1>Other page</h1>,
                loader: answer('other'),
                path: 'other',
              },
            ],
            ErrorBoundary: () => <h1>Layout error</h1>,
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
    {initialEntries: ['/list']}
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
  ])(
    'keeps the page and what was typed: $name',
    async ({message, options, to}) => {
      const {router, screen, setFailing} = await renderApp();
      setFailing(true);

      await router.navigate(to, options);

      await expect.element(screen.getByText(message)).toBeVisible();
      await expect.element(screen.getByLabelText('Draft')).toHaveValue('typed');
      expect(router.state.location.pathname).toBe('/list');
    }
  );

  test('keeps the page when the root leaves itself out of a load', async () => {
    const {router, screen, setFailing} = await renderApp({
      shouldRevalidate: () => false,
    });
    setFailing(true);

    await router.navigate('/list?page=2');

    await expect.element(screen.getByText(LOAD_FAILED)).toBeVisible();
    await expect.element(screen.getByLabelText('Draft')).toHaveValue('typed');
    await router.navigate('/other');
    await expect.element(screen.getByText('Layout error')).toBeVisible();
  });

  test('shows the layout error page for a new page', async () => {
    const {router, screen, setFailing} = await renderApp();
    setFailing(true);

    await router.navigate('/other');

    await expect.element(screen.getByText('Layout error')).toBeVisible();
    await expect.element(screen.getByText('Header')).toBeVisible();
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
