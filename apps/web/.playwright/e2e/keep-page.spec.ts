import type {Page} from '@playwright/test';
import {ACTION_PATHS} from '~/action-paths';
import {expect, test} from '../fixtures';
import {hydration} from '../utils';

// The router React Router's own entry puts on the window. No page here has a
// router form, so the spec sends one through it.
type RouterWindow = Window & {
  __reactRouterDataRouter: {
    navigate: (
      to: string,
      options: {formData: FormData; formMethod: 'post'}
    ) => Promise<void>;
  };
};

// On the context, not the page: the page's requests go through the mock service
// worker, which a page route does not see.
const isDataRequest = ({pathname}: URL): boolean => pathname.endsWith('.data');

const openPageWithDraft = async (page: Page) => {
  await page.goto('/');
  await hydration(page);
  await page.evaluate(() => {
    const draft = document.createElement('input');
    draft.setAttribute('aria-label', 'Draft');
    draft.style.marginTop = '200vh';
    document.querySelector('main')?.append(draft);
  });
  const draft = page.getByRole('textbox', {name: 'Draft'});
  await draft.fill('unsaved words');

  return draft;
};

const message = '[data-slot="toast-title"][data-type="error"]';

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
  await expect(page.locator(message)).toHaveCount(1);
  await expect(draft).toHaveValue('unsaved words');

  await context.unroute(isDataRequest);
  await page.locator('[data-slot="toast-action"]').click();
  await expect(page.locator(message)).toHaveCount(0);
  await expect(draft).toHaveValue('unsaved words');
});

test('a form that posts to another address stays when it is not sent', async ({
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

  await expect(page.locator(message)).toHaveCount(1);
  await expect(page).toHaveURL('/');
  await expect(draft).toHaveValue('unsaved words');
  await expect.poll(getScroll).toBe(scroll);
});
