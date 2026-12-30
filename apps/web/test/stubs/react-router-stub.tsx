import type {
  ActionFunction,
  LoaderFunctionArgs,
  RouteObject,
} from 'react-router';
import {createRoutesStub} from 'react-router';
import type {ReactRenderer} from '@storybook/react-vite';
import type {
  DecoratorFunction,
  PartialStoryFn,
  StoryContext,
} from 'storybook/internal/types';
import {ACTION_PATHS} from '~/action-paths';

type ReactRouterDecoratorOptions = {
  action?: ActionFunction;
  /** Per-path action. Overrides the no-op ACTION_PATHS entry for the same path; adds a route for a path not in ACTION_PATHS. */
  actions?: Record<string, ActionFunction>;
  /** Each path renders `Navigated to {path}` inside a main landmark, so a play can assert arrival by visible text. */
  destinations?: string[];
  /** The main route's id, so `useRouteLoaderData(id)` reads its `loader` data (`'root'` for the root loader). */
  id?: string;
  /** The URL the stub starts at; defaults to `path`, so a param route can declare `/items/:id` and start at `/items/1`. */
  initialEntry?: string;
  loader?: (args: LoaderFunctionArgs) => Promise<unknown>;
  path?: string;
  /** Binds a route module's data functions. `clientLoader` and `clientAction` run as the stub route's `loader` and `action`. */
  route?: RouteBinding;
};

type RouteBinding = {
  action?: RouteDataFunction;
  clientAction?: RouteDataFunction;
  clientLoader?: RouteDataFunction;
  HydrateFallback?: RouteObject['HydrateFallback'];
  loader?: RouteDataFunction;
};

// A route module types its data functions with its generated args (typed
// params, a clientLoader's `serverLoader`), which the stub route's generic args
// do not satisfy, so a binding typed as `RouteObject['loader']` rejects every
// route with a param or a client function. The stub only forwards them.
type RouteDataFunction = (args: never) => unknown;

// The server resolves a `loader` before the first paint. The stub runs it in the
// browser, where React Router warns about a route with no fallback.
const renderNothing = () => null;

const bindRoute = (
  route: RouteBinding,
  topLevel: Pick<ReactRouterDecoratorOptions, 'action' | 'loader'>
): Pick<RouteObject, 'action' | 'HydrateFallback' | 'loader'> => {
  if (topLevel.loader ?? topLevel.action) {
    throw new Error(
      'stubs.reactRouter: `route` cannot be combined with the top-level `loader` or `action` option; pass them inside `route`.'
    );
  }

  if (route.loader && route.clientLoader) {
    throw new Error(
      'stubs.reactRouter: `route.loader` and `route.clientLoader` are both set; a route module exports one or the other.'
    );
  }

  if (route.action && route.clientAction) {
    throw new Error(
      'stubs.reactRouter: `route.action` and `route.clientAction` are both set; a route module exports one or the other.'
    );
  }

  return {
    action: (route.action ?? route.clientAction) as RouteObject['action'],
    // A route with a `clientLoader` needs its own fallback, so one without it
    // keeps React Router's warning.
    HydrateFallback:
      route.HydrateFallback ?? (route.clientLoader ? undefined : renderNothing),
    loader: (route.loader ?? route.clientLoader) as RouteObject['loader'],
  };
};

const decorator =
  (
    options?:
      | ((context: StoryContext) => ReactRouterDecoratorOptions)
      | ReactRouterDecoratorOptions
  ): DecoratorFunction<ReactRenderer> =>
  (Story: PartialStoryFn, context: StoryContext) => {
    const resolvedOptions =
      typeof options === 'function' ? options(context) : options;
    const {
      action,
      actions = {},
      destinations = [],
      id,
      initialEntry,
      path = '/',
      route: routeModule,
      ...rest
    } = resolvedOptions ?? {};
    const routeBinding =
      routeModule ?
        bindRoute(routeModule, {action, loader: rest.loader})
      : undefined;

    const reactRouterStub = createRoutesStub([
      {
        action,
        Component: () => <Story />,
        HydrateFallback: renderNothing,
        ...rest,
        ...routeBinding,
        // A plain `id` key, present as undefined when unset, fails
        // createRoutesStub's route type, so the key is added only when set.
        ...(id === undefined ? {} : {id}),
        path,
      },
      // Every path in ACTION_PATHS. A router submission (`<Form>`, a fetcher)
      // to one the router cannot match answers 404 and replaces the story with
      // its error boundary, so a story rendering that control fails in a way
      // that looks unrelated to it. A control that posts with `fetch` is mocked
      // through msw instead.
      // Reading the app's own declarations is the one app dependency this file
      // takes, and it is deliberate: leaving each story to pass its own path is
      // what let this set fall behind the routes the app actually serves.
      // Dropping that module breaks every story using this decorator at import,
      // which is the loud direction to fail in next to an entry that silently
      // stops matching.
      ...Object.values(ACTION_PATHS)
        .filter((actionPath) => !(actionPath in actions))
        .map((actionPath) => ({
          action: () => {},
          path: actionPath,
        })),
      ...Object.entries(actions).map(([actionPath, pathAction]) => ({
        action: pathAction,
        path: actionPath,
      })),
      ...destinations.map((destination) => ({
        Component: () => (
          <main>
            <p>Navigated to {destination}</p>
          </main>
        ),
        path: destination,
      })),
    ]);

    return reactRouterStub({initialEntries: [initialEntry ?? path]});
  };

export default decorator;
