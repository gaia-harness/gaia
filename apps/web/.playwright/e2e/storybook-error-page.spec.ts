import {expect, test} from '../fixtures';
import {loadStory, waitForRender} from '../storybook';

// `NODE_ENV` is fixed when a bundle is built, so only a production bundle runs
// the production branch, and the built Storybook is one.
test('a browser error in production shows the generic text, with no message or stack', async ({
  page,
}) => {
  await loadStory(
    page,
    'components-errors-rooterrorboundary--server-error',
    'light'
  );
  await waitForRender(page);

  await expect(
    page.getByRole('heading', {name: 'An unexpected error occurred'})
  ).toBeVisible();
  await expect(page.getByText('Something broke while rendering')).toHaveCount(
    0
  );
  await expect(page.getByText('at Dashboard')).toHaveCount(0);
});
