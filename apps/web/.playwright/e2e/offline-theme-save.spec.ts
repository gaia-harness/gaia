import {ACTION_PATHS} from '~/action-paths';
import {expect, test} from '../fixtures';
import {hydration} from '../utils';

test('typed text survives a theme save made offline', async ({
  context,
  page,
}) => {
  await page.goto('/');
  await hydration(page);
  await page.evaluate(() => {
    const draft = document.createElement('input');
    draft.setAttribute('aria-label', 'Draft');
    document.querySelector('main')?.append(draft);
  });
  const draft = page.getByRole('textbox', {name: 'Draft'});
  await draft.fill('unsaved words');

  await context.setOffline(true);
  await page
    .locator(`form[action="${ACTION_PATHS.themeSwitch}"] button`)
    .click();

  await expect(
    page.locator('[data-slot="toast-title"][data-type="error"]').first()
  ).toBeVisible();
  await expect(draft).toHaveValue('unsaved words');
});
