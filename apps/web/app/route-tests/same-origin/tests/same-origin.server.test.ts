import type {ServerBuild} from 'react-router';
import {createRequestHandler} from 'react-router';
import {beforeEach, describe, expect, test, vi} from 'vitest';
import * as entryServer from '~/entry.server';
import type {CrossOriginHandle} from '~/middleware/same-origin.server';
import {middleware} from '~/root';

vi.mock('virtual:msw', () => ({}));

// The server entry starts MSW as it loads when `MSW_ENABLED` is on, as it is in CI.
vi.hoisted(() => {
  vi.stubEnv('MSW_ENABLED', 'false');
});

// Three routes under the app's real root middleware and real server entry, so
// a request takes the path it takes in production, whatever routes exist.
const action = vi.fn(() => null);
const renderNothing = () => null;

const routes = {
  page: {
    id: 'page',
    module: {action, default: renderNothing},
    parentId: 'root',
    path: 'page',
  },
  resource: {
    id: 'resource',
    module: {action},
    parentId: 'root',
    path: 'resource/:id',
  },
  root: {
    id: 'root',
    module: {default: renderNothing, middleware},
    path: '',
  },
  webhook: {
    id: 'webhook',
    module: {
      action,
      handle: {allowCrossOriginPosts: true} satisfies CrossOriginHandle,
    },
    parentId: 'root',
    path: 'webhook',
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

vi.doMock('virtual:react-router/server-build', () => ({
  basename: undefined,
  routes,
}));

const handleRequest = createRequestHandler(build, 'production');

// `http:`, as the server sees a request from a proxy that ends TLS.
const post = async (path: string, headers: Record<string, string>) => {
  const response = await handleRequest(
    new Request(`https://www.example.com${path}`, {headers, method: 'POST'})
  );
  await response.body?.cancel();

  return response.status;
};

const ANOTHER_ORIGIN = {
  Origin: 'https://www.example.org',
  'Sec-Fetch-Site': 'cross-site',
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('a post to a route with no component', () => {
  test.each([
    [
      "the app's own page",
      {Origin: 'https://www.example.com', 'Sec-Fetch-Site': 'same-origin'},
    ],
    [
      "the app's own page, with no Sec-Fetch-Site header",
      {Origin: 'https://www.example.com'},
    ],
  ])('from %s runs the action', async (_from, headers) => {
    expect(await post('/resource/1', headers)).toBe(200);
    expect(action).toHaveBeenCalledTimes(1);
  });

  test.each<[string, Record<string, string>]>([
    ['another origin', ANOTHER_ORIGIN],
    [
      'another origin, with no Sec-Fetch-Site header',
      {Origin: 'https://www.example.org'},
    ],
    [
      'another subdomain',
      {Origin: 'https://blog.example.com', 'Sec-Fetch-Site': 'same-site'},
    ],
    [
      'another subdomain, with no Sec-Fetch-Site header',
      {Origin: 'https://blog.example.com'},
    ],
    ['a sender that names no origin', {}],
  ])('from %s is refused', async (_from, headers) => {
    expect(await post('/resource/1', headers)).toBe(403);
    expect(action).not.toHaveBeenCalled();
  });

  test('from another origin runs the action when the route allows it', async () => {
    expect(await post('/webhook', ANOTHER_ORIGIN)).toBe(200);
    expect(action).toHaveBeenCalledTimes(1);
  });
});

test('a post to a page that names no origin is still accepted', async () => {
  expect(await post('/page', {})).toBe(200);
  expect(action).toHaveBeenCalledTimes(1);
});
