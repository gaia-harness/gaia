import {ACTION_PATHS} from '~/action-paths';
import {expect, test} from '../fixtures';
import {errorToast, openPageWithDraft} from '../utils';

// The router React Router's own entry puts on the window. No page here has a
// router form or a fetcher that loads, so the specs send theirs through it.
type RouterWindow = Window & {
  __reactRouterDataRouter: {
    fetch: (key: string, routeId: string, to: string) => Promise<void>;
    navigate: (
      to: string,
      options: {formData: FormData; formMethod: 'post'}
    ) => Promise<void>;
  };
};

// On the context, not the page: the page's requests go through the mock service
// worker, which a page route does not see.
const isDataRequest = ({pathname}: URL): boolean => pathname.endsWith('.data');

// React Router's docs call the results `app/middleware/keep-page.ts` changes
// read-only, so this fails when an update stops honoring them.
test('the page stays when a data request fails', async ({context, page}) => {
  const draft = await openPageWithDraft(page);
  await context.route(isDataRequest, async (route) =>
    route.fulfill({body: 'Bad gateway', status: 502})
  );

  // The saved theme loads the page's data again, and that load fails.
  await page
    .locator(`form[action="${ACTION_PATHS.themeSwitch}"] button`)
    .click();
  await expect(errorToast(page)).toHaveCount(1);
  await expect(draft).toHaveValue('unsaved words');

  await context.unroute(isDataRequest);
  await page.locator('[data-slot="toast-action"]').click();
  await expect(errorToast(page)).toHaveCount(0);
  await expect(draft).toHaveValue('unsaved words');
});

test('a form stays when its post to another address fails', async ({
  context,
  page,
}) => {
  const draft = await openPageWithDraft(page);
  await context.route(isDataRequest, async (route) =>
    route.request().method() === 'POST' ?
      route.fulfill({body: 'Bad gateway', status: 502})
    : route.continue()
  );
  const getScroll = async () => page.evaluate(() => window.scrollY);
  const scroll = await getScroll();
  expect(scroll).toBeGreaterThan(0);

  await page.evaluate(async (path) => {
    const formData = new FormData();
    formData.set('theme', 'dark');
    // eslint-disable-next-line no-underscore-dangle -- React Router's name
    await (window as unknown as RouterWindow).__reactRouterDataRouter.navigate(
      path,
      {formData, formMethod: 'post'}
    );
  }, ACTION_PATHS.themeSwitch);

  await expect(errorToast(page)).toHaveCount(1);
  await expect(page).toHaveURL('/');
  await expect(draft).toHaveValue('unsaved words');
  await expect.poll(getScroll).toBe(scroll);
});

test('the message closes once the same fetcher loads from another address', async ({
  context,
  page,
}) => {
  await openPageWithDraft(page);
  const search = async (letters: string) =>
    page.evaluate(
      async (to) =>
        // eslint-disable-next-line no-underscore-dangle -- React Router's name
        (window as unknown as RouterWindow).__reactRouterDataRouter.fetch(
          'search',
          'root',
          to
        ),
      `/?index&q=${letters}`
    );
  await context.route(isDataRequest, async (route) =>
    route.fulfill({body: 'Bad gateway', status: 502})
  );
  await search('a');
  await expect(errorToast(page)).toHaveCount(1);
  await context.unroute(isDataRequest);

  await search('ab');

  await expect(errorToast(page)).toHaveCount(0);
});
