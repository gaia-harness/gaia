import type {ServerBuild} from 'react-router';
import {createRequestHandler} from 'react-router';
import {beforeEach, describe, expect, test, vi} from 'vitest';
import * as entryServer from '~/entry.server';
import {middleware} from '~/root';

vi.mock('virtual:msw', () => ({}));

// A catch-all page under the app's real root middleware and real server entry,
// so a request takes the path it takes in production, whatever routes exist.
const rootLoader = vi.fn(() => null);
const pageLoader = vi.fn(() => null);
const pageAction = vi.fn(() => null);
const renderNothing = () => null;

const routes = {
  page: {
    id: 'page',
    module: {action: pageAction, default: renderNothing, loader: pageLoader},
    parentId: 'root',
    path: '*',
  },
  root: {
    id: 'root',
    module: {default: renderNothing, loader: rootLoader, middleware},
    path: '',
  },
};

// Only the fields React Router reads to serve these requests.
const build = {
  assets: {routes},
  entry: {module: entryServer},
  routeDiscovery: {mode: 'initial'},
  routes,
  ssr: true,
} as unknown as ServerBuild;

const handleRequest = createRequestHandler(build, 'production');

const send = async (
  target: string,
  {method = 'GET', origin = 'http://localhost'} = {}
) => {
  const response = await handleRequest(
    new Request(`${origin}${target}`, {method})
  );
  await response.body?.cancel();

  return {
    location: response.headers.get('Location'),
    status: response.status,
  };
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('page URLs', () => {
  test.each([
    ['GET', '/about/?x=1', '/about?x=1'],
    ['HEAD', '/about/?x=1', '/about?x=1'],
    ['GET', '/Some/Mixed-Case/', '/Some/Mixed-Case'],
  ])(
    '%s %s redirects to %s before any loader runs',
    async (method, target, location) => {
      expect(await send(target, {method})).toEqual({location, status: 301});
      expect(rootLoader).not.toHaveBeenCalled();
      expect(pageLoader).not.toHaveBeenCalled();
    }
  );

  test.each([
    ['the home page', '/'],
    ['a path with capitals', '/some/Mixed-Case'],
    ['a trailing slash after another host', '//example.com/'],
    ['a trailing slash after another host', '/.//example.com/'],
    ['a trailing slash after another host', String.raw`/\example.com/`],
    ['a trailing slash after another host', '///example.com/'],
    ['a client-side data request', '/about/_.data'],
  ])('serves %s without a redirect: %s', async (_name, target) => {
    expect(await send(target)).toEqual({location: null, status: 200});
    expect(rootLoader).toHaveBeenCalledTimes(1);
  });

  test('a POST to a path with a trailing slash runs its action, with no redirect', async () => {
    expect(await send('/about/', {method: 'POST'})).toEqual({
      location: null,
      status: 200,
    });
    expect(pageAction).toHaveBeenCalledTimes(1);
  });

  test('a www host is served without a redirect', async () => {
    expect(await send('/about', {origin: 'https://www.example.com'})).toEqual({
      location: null,
      status: 200,
    });
  });
});
