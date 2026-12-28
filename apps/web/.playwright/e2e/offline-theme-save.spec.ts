import {ACTION_PATHS} from '~/action-paths';
import {expect, test} from '../fixtures';
import {errorToast, openPageWithDraft} from '../utils';

test('typed text survives a theme save made offline', async ({
  context,
  page,
}) => {
  const draft = await openPageWithDraft(page);

  await context.setOffline(true);
  await page
    .locator(`form[action="${ACTION_PATHS.themeSwitch}"] button`)
    .click();

  await expect(errorToast(page).first()).toBeVisible();
  await expect(draft).toHaveValue('unsaved words');
});
