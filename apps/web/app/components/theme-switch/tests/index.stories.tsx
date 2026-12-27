import i18next from 'i18next';
import {delay, http, HttpResponse} from 'msw';
import type {SetupWorker} from 'msw/browser';
import {expect, fn, userEvent, waitFor, within} from 'storybook/test';
import stubs from 'test/stubs';
import preview from '#.storybook/preview';
import {ACTION_PATHS} from '~/action-paths';
import {Toaster} from '~/components/ui/toast';
import ThemeSwitch from '..';
import type {ThemeSwitchProps} from '..';

type StoryArgs = ThemeSwitchProps & {
  onSubmit: (theme: FormDataEntryValue | null) => void;
};

const meta = preview.type<{args: StoryArgs}>().meta({
  args: {onSubmit: fn()},
  beforeEach: ({args, msw}) => {
    msw.use(
      http.post(ACTION_PATHS.themeSwitch, async ({request}) => {
        const formData = await request.formData();

        args.onSubmit(formData.get('theme'));

        return HttpResponse.json({result: 'success'});
      })
    );
  },
  component: ThemeSwitch,
  decorators: [stubs.reactRouter(), stubs.state()],
  parameters: {
    wrap: 'p-4',
  },
  render: ({userPreference}) => <ThemeSwitch userPreference={userPreference} />,
  title: 'Components/ThemeSwitch',
});

export const Default = meta.story({});

export const Light = meta.story({
  args: {userPreference: 'light'},
});

export const Dark = meta.story({
  args: {userPreference: 'dark'},
});

export const Cycle = meta.story({
  render: () => (
    <div className="flex gap-2">
      <ThemeSwitch />
      <ThemeSwitch userPreference="light" />
      <ThemeSwitch userPreference="dark" />
    </div>
  ),
});

Cycle.test(
  'offers the next theme at each step and posts it when clicked',
  async ({args, canvas}) => {
    const steps = [
      {name: i18next.t('theme.enableLightMode'), next: 'light'},
      {name: i18next.t('theme.enableDarkMode'), next: 'dark'},
      {name: i18next.t('theme.useSystemTheme'), next: 'system'},
    ];

    for (const [index, {name, next}] of steps.entries()) {
      await userEvent.click(await canvas.findByRole('button', {name}));

      await waitFor(async () => {
        await expect(args.onSubmit).toHaveBeenCalledTimes(index + 1);
      });

      await expect(args.onSubmit).toHaveBeenLastCalledWith(next);
    }
  }
);

// Long enough to see the choice shown before the server answers.
const ANSWER_DELAY_MILLISECONDS = 200;

const failFirstSave = ({msw}: {msw: Pick<SetupWorker, 'use'>}) => {
  msw.use(
    http.post(
      ACTION_PATHS.themeSwitch,
      async () => {
        await delay(ANSWER_DELAY_MILLISECONDS);

        return new HttpResponse(null, {status: 500});
      },
      {once: true}
    )
  );
};

export const SaveFailure = meta.story({
  beforeEach: failFirstSave,
  render: () => (
    <>
      <input aria-label="Draft" />
      <ThemeSwitch userPreference="light" />
      <Toaster />
    </>
  ),
});

SaveFailure.test(
  'goes back, keeps typed text, reports the failure and saves on the next try',
  async ({args, canvas, canvasElement, userEvent: user}) => {
    const draft = canvas.getByRole('textbox', {name: 'Draft'});
    const unchosen = {name: i18next.t('theme.enableDarkMode')};

    await user.type(draft, 'unsaved words');
    await user.click(canvas.getByRole('button', unchosen));
    await canvas.findByRole('button', {
      name: i18next.t('theme.useSystemTheme'),
    });

    await within(canvasElement.ownerDocument.body).findAllByText(
      i18next.t('saveFailed', {ns: 'errors'})
    );
    await expect(draft).toHaveValue('unsaved words');

    await user.click(await canvas.findByRole('button', unchosen));

    await waitFor(async () => {
      await expect(args.onSubmit).toHaveBeenLastCalledWith('dark');
    });
    // The retry closes the message; axe would otherwise scan it mid-exit.
    await waitFor(async () => {
      await expect(
        within(canvasElement.ownerDocument.body).queryAllByText(
          i18next.t('saveFailed', {ns: 'errors'})
        )
      ).toHaveLength(0);
    });
  }
);

export const PressedTwice = meta.story({
  beforeEach: failFirstSave,
  render: () => (
    <>
      <ThemeSwitch userPreference="light" />
      <Toaster />
    </>
  ),
});

PressedTwice.test(
  'ignores the answer to an older choice',
  async ({args, canvas, canvasElement, userEvent: user}) => {
    await user.click(
      canvas.getByRole('button', {name: i18next.t('theme.enableDarkMode')})
    );
    await user.click(
      await canvas.findByRole('button', {
        name: i18next.t('theme.useSystemTheme'),
      })
    );

    await waitFor(async () => {
      await expect(args.onSubmit).toHaveBeenLastCalledWith('system');
    });
    await delay(ANSWER_DELAY_MILLISECONDS * 2);
    await expect(
      within(canvasElement.ownerDocument.body).queryAllByText(
        i18next.t('saveFailed', {ns: 'errors'})
      )
    ).toHaveLength(0);
  }
);

export const FailedTwice = meta.story({
  beforeEach: ({msw}) => {
    msw.use(
      http.post(
        ACTION_PATHS.themeSwitch,
        () => new HttpResponse(null, {status: 500})
      )
    );
  },
  render: () => (
    <>
      <ThemeSwitch userPreference="light" />
      <Toaster />
    </>
  ),
});

FailedTwice.test(
  'reports a second failure with a new message',
  async ({canvas, canvasElement, userEvent: user}) => {
    const unchosen = {name: i18next.t('theme.enableDarkMode')};
    const findMessages = async () =>
      within(canvasElement.ownerDocument.body).findAllByText(
        i18next.t('saveFailed', {ns: 'errors'})
      );

    await user.click(canvas.getByRole('button', unchosen));
    const [first] = await findMessages();
    await user.click(await canvas.findByRole('button', unchosen));

    // A new element is what a live region announces.
    await waitFor(async () => {
      await expect(first).not.toBeInTheDocument();
    });
    const messages = await findMessages();
    await expect(messages.length).toBeGreaterThan(0);
  }
);
