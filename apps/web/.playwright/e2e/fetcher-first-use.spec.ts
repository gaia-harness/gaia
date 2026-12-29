import type {Page} from '@playwright/test';
import {expect, test} from '@playwright/test';
import type {PreviewServer} from 'vite';
import {preview} from 'vite';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {errorToast} from '../utils';

const packageDirectory = fileURLToPath(new URL('../..', import.meta.url));
const appDirectory = path.join(packageDirectory, '.playwright/fetcher-app');

// The cases run in order, so they share one build per project and repeat.
test.describe.configure({mode: 'default'});

let server: PreviewServer;
let origin: string;

// A production build: how the browser gets a route's code differs in development.
test.beforeAll(async () => {
  test.setTimeout(120_000);
  // Read by the app's config, for the build here and for the preview.
  process.env.FETCHER_APP_WORKER = String(test.info().parallelIndex);
  execFileSync(
    path.join(packageDirectory, 'node_modules/.bin/react-router'),
    ['build', appDirectory],
    {
      cwd: packageDirectory,
      env: {...process.env, NODE_ENV: 'production'},
      stdio: 'pipe',
    }
  );
  server = await preview({
    logLevel: 'error',
    preview: {host: '127.0.0.1', port: 0},
    root: appDirectory,
  });
  origin = server.resolvedUrls!.local[0]!;
});

test.afterAll(async () => server.close());

type FirstUse = {
  button: string;
  open: (page: Page) => Promise<unknown>;
  path: string;
  title: string;
};

const openDocument = async (page: Page) => page.goto(`${origin}page`);

// The browser then renders the page itself, with no server HTML for it.
const openFromLink = async (page: Page) => {
  await page.goto(origin);
  await page.getByRole('link', {name: 'Page'}).click();
};

// Leaves the first document before the code arrives. Firefox and WebKit count that
// as a failed download, so this case fails there.
const openAndRefresh = async (page: Page) => {
  const code = '**/assets/search-*';
  // Never answered, so the refresh interrupts it.
  await page.route(code, () => undefined, {times: 1});
  const request = page.waitForRequest(code);
  await openDocument(page);
  await request;
  await page.reload();
};

const FIRST_USES: FirstUse[] = [
  {
    button: 'Search',
    open: openDocument,
    path: '/search',
    title: 'load on a page opened as a document',
  },
  {
    button: 'Save',
    open: openDocument,
    path: '/save',
    title: 'post on a page opened as a document',
  },
  {
    button: 'Search',
    open: openFromLink,
    path: '/search',
    title: 'load on a page opened from a link',
  },
  {
    button: 'Save',
    open: openFromLink,
    path: '/save',
    title: 'post on a page opened from a link',
  },
  {
    button: 'Search',
    open: openAndRefresh,
    path: '/search',
    title: 'load on a page refreshed during the download',
  },
];

for (const {button, open, path: fetcherPath, title} of FIRST_USES) {
  test(`the page stays when a fetcher's first ${title} fails`, async ({
    context,
    page,
  }) => {
    const requested: string[] = [];
    const loaded: string[] = [];
    page.on('request', (request) => {
      requested.push(new URL(request.url()).pathname);
    });
    page.on('requestfinished', (request) => {
      loaded.push(new URL(request.url()).pathname);
    });
    await open(page);
    const draft = page.getByRole('textbox', {name: 'Draft'});
    await draft.fill('unsaved words');
    await expect
      .poll(() => loaded.join(' '))
      .toContain(`/assets${fetcherPath}-`);

    // Started requests, so one still in flight or failed counts too.
    expect(requested).not.toContain(`${fetcherPath}.data`);
    await expect(page.getByRole('link')).toHaveCount(0);

    await context.route('**', async (route) => route.abort());
    await page.getByRole('button', {name: button}).click();

    await expect(errorToast(page)).toHaveCount(1);
    await expect(draft).toHaveValue('unsaved words');
  });
}

// React Router reloads the page when a route's code cannot load.
for (const {delay, title} of [
  {delay: 0, title: 'at once'},
  {delay: 1500, title: 'slowly'},
]) {
  test(`code that always fails ${title} reloads the page only once`, async ({
    context,
    page,
  }) => {
    let documentCount = 0;
    page.on('domcontentloaded', () => {
      documentCount += 1;
    });
    await context.route('**/assets/search-*', async (route) => {
      await setTimeout(delay);
      await route.abort();
    });
    await openDocument(page);
    await expect.poll(() => documentCount).toBe(2);

    // eslint-disable-next-line playwright/no-networkidle -- a third load would start from a request, and only this waits for the last one to end
    await page.waitForLoadState('networkidle');
    const draft = page.getByRole('textbox', {name: 'Draft'});
    await draft.fill('unsaved words');

    expect(documentCount).toBe(2);
    await expect(draft).toHaveValue('unsaved words');
  });
}

test('after one failed download, no other address or path is prepared', async ({
  context,
  page,
}) => {
  let documentCount = 0;
  page.on('domcontentloaded', () => {
    documentCount += 1;
  });
  let requested: string[] = [];
  page.on('request', (request) => {
    // Keeps only what the newest document asks for.
    if (request.isNavigationRequest()) requested = [];
    requested.push(new URL(request.url()).pathname);
  });
  await context.route('**/assets/search-*', async (route) => route.abort());
  await page.goto(`${origin}page?item=1`);
  await expect.poll(() => documentCount).toBe(2);
  const draft = page.getByRole('textbox', {name: 'Draft'});
  await draft.fill('unsaved words');

  await page.getByRole('button', {name: 'Next item'}).click();
  await expect(page.locator('a[href="/items/2"]')).toHaveCount(1);
  // Nothing on the page shows that no download follows, so allow time for one.
  await setTimeout(1000);

  expect(documentCount).toBe(2);
  expect(requested.join(' ')).not.toContain('/assets/save-');
  await expect(draft).toHaveValue('unsaved words');
});
