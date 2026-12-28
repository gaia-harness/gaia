import i18next from 'i18next';
import {expect, within} from 'storybook/test';
import stubs from 'test/stubs';
import preview from '#.storybook/preview';
import RouteError from '..';

const serverError = new Error('Something broke while loading');

// Pinned: a live stack changes with every build.
serverError.stack = `Error: Something broke while loading
    at loader (app/routes/_public.items.tsx:12:9)`;

const meta = preview.meta({
  args: {error: 'Bad gateway'},
  component: RouteError,
  decorators: [stubs.reactRouter()],
  title: 'Components/Errors/RouteError',
});

export const Default = meta.story({});

Default.test(
  'shows the heading in the layout, with a way to try again',
  async ({canvas}) => {
    const main = within(canvas.getByRole('main'));

    await expect(
      main.getByRole('heading', {
        level: 1,
        name: i18next.t('pageNotLoaded', {ns: 'errors'}),
      })
    ).toBeVisible();
    await expect(
      main.getByRole('button', {name: i18next.t('tryAgain', {ns: 'errors'})})
    ).toBeVisible();
  }
);

export const NotFound = meta.story({
  args: {
    error: {data: '', internal: false, status: 404, statusText: 'Not Found'},
  },
});

NotFound.test('offers no retry for a missing page', async ({canvas}) => {
  await expect(
    canvas.getByRole('heading', {
      level: 1,
      name: i18next.t('pageNotFound', {ns: 'errors'}),
    })
  ).toBeVisible();
  await expect(canvas.queryByRole('button')).not.toBeInTheDocument();
});

export const WithStack = meta.story({args: {error: serverError}});
