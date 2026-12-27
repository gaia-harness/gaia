import {I18nextProvider} from 'react-i18next';
import i18next from 'i18next';
import {delay, http, HttpResponse} from 'msw';
import {expect, fireEvent, fn, waitFor, within} from 'storybook/test';
import stubs from 'test/stubs';
import preview from '#.storybook/preview';
import {ACTION_PATHS} from '~/action-paths';
import {Toaster} from '~/components/ui/toast';
import i18nConfig, {DEFAULT_LOCALE} from '~/i18n';
import LanguageSelect from '..';

const OTHER_LANGUAGE = (DEFAULT_LOCALE as string) === 'ja' ? 'en' : 'ja';

type StoryArgs = {
  actionDelayMilliseconds: number;
  languages: string[];
  onSubmit: (language: FormDataEntryValue | null) => void;
};

const meta = preview.type<{args: StoryArgs}>().meta({
  args: {
    actionDelayMilliseconds: 0,
    languages: [DEFAULT_LOCALE, OTHER_LANGUAGE],
    onSubmit: fn(),
  },
  beforeEach: ({args, msw}) => {
    msw.use(
      http.post(ACTION_PATHS.setLanguage, async ({request}) => {
        const formData = await request.formData();

        await delay(args.actionDelayMilliseconds);
        args.onSubmit(formData.get('language'));

        return new HttpResponse(null, {headers: {location: '/'}, status: 302});
      })
    );
  },
  component: LanguageSelect,
  decorators: [stubs.reactRouter()],
  parameters: {
    wrap: 'p-4',
  },
  render: ({languages}) => <LanguageSelect languages={languages} />,
  title: 'Components/LanguageSelect',
});

// Long enough for a stray submission to reach the action before asserting none did.
const SETTLE_MILLISECONDS = 50;

const settle = async () =>
  new Promise((resolve) => {
    setTimeout(resolve, SETTLE_MILLISECONDS);
  });

const findSelect = async (canvas: {
  findByRole: (role: string, options: {name: string}) => Promise<HTMLElement>;
}) => canvas.findByRole('combobox', {name: i18next.t('language')});

// A closed native select changes value on Arrow keys (Windows browsers), and
// Chromium's closed-select arrow behavior is platform-dependent, so the keyboard
// path is a keydown followed by the change it causes.
const arrowTo = async (select: HTMLElement, value: string) => {
  await fireEvent.keyDown(select, {key: 'ArrowDown'});
  await fireEvent.change(select, {target: {value}});
};

const expectSubmittedOnce = async (
  onSubmit: StoryArgs['onSubmit'],
  language: string
) => {
  await waitFor(async () => {
    await expect(onSubmit).toHaveBeenCalledTimes(1);
  });
  await expect(onSubmit).toHaveBeenCalledWith(language);
};

export const Default = meta.story({});

Default.test(
  'submits when a language is chosen with the pointer',
  async ({args, canvas, userEvent}) => {
    const select = await findSelect(canvas);

    // An earlier arrow keydown must not swallow the pointer choice.
    await fireEvent.keyDown(select, {key: 'ArrowDown'});
    await userEvent.selectOptions(select, OTHER_LANGUAGE);

    await expectSubmittedOnce(args.onSubmit, OTHER_LANGUAGE);
  }
);

Default.test(
  'does not submit when an arrow key only moves the selection',
  async ({args, canvas}) => {
    const select = await findSelect(canvas);

    await arrowTo(select, OTHER_LANGUAGE);

    await settle();
    await expect(args.onSubmit).not.toHaveBeenCalled();
  }
);

Default.test('submits on Enter', async ({args, canvas, userEvent}) => {
  const select = await findSelect(canvas);

  await userEvent.tab();
  await expect(select).toHaveFocus();
  await arrowTo(select, OTHER_LANGUAGE);
  await userEvent.keyboard('{Enter}');
  await expectSubmittedOnce(args.onSubmit, OTHER_LANGUAGE);

  // Leaving after Enter must not submit a second time.
  await userEvent.tab();
  await settle();
  await expect(args.onSubmit).toHaveBeenCalledTimes(1);
});

Default.test(
  'submits on leaving the select',
  async ({args, canvas, userEvent}) => {
    const select = await findSelect(canvas);

    await userEvent.tab();
    await expect(select).toHaveFocus();
    await arrowTo(select, OTHER_LANGUAGE);
    await userEvent.tab();
    await expect(select).not.toHaveFocus();

    await expectSubmittedOnce(args.onSubmit, OTHER_LANGUAGE);
  }
);

Default.test(
  'does not submit when leaving back on the current language',
  async ({args, canvas, userEvent}) => {
    const select = await findSelect(canvas);

    select.focus();
    await arrowTo(select, OTHER_LANGUAGE);
    await arrowTo(select, DEFAULT_LOCALE);
    await userEvent.tab();

    await settle();
    await expect(args.onSubmit).not.toHaveBeenCalled();
  }
);

export const InFlightSubmit = meta.story({
  args: {actionDelayMilliseconds: SETTLE_MILLISECONDS},
});

InFlightSubmit.test(
  'submits the latest choice when it changes during an in-flight submit',
  async ({args, canvas, userEvent}) => {
    const select = await findSelect(canvas);

    await userEvent.selectOptions(select, OTHER_LANGUAGE);
    await userEvent.selectOptions(select, DEFAULT_LOCALE);

    await waitFor(async () => {
      await expect(args.onSubmit).toHaveBeenLastCalledWith(DEFAULT_LOCALE);
    });
  }
);

export const SaveFailure = meta.story({
  beforeEach: ({msw}) => {
    msw.use(
      http.post(
        ACTION_PATHS.setLanguage,
        () => new HttpResponse(null, {status: 500}),
        {once: true}
      )
    );
  },
  render: ({languages}) => (
    <>
      <LanguageSelect languages={languages} />
      <Toaster />
    </>
  ),
});

SaveFailure.test(
  'shows the language in force and submits the same choice again',
  async ({args, canvas, canvasElement, userEvent}) => {
    const select = await findSelect(canvas);

    await userEvent.selectOptions(select, OTHER_LANGUAGE);
    await within(canvasElement.ownerDocument.body).findAllByText(
      i18next.t('saveFailed', {ns: 'errors'})
    );
    await waitFor(async () => {
      await expect(select).toHaveValue(DEFAULT_LOCALE);
    });

    await userEvent.selectOptions(select, OTHER_LANGUAGE);

    await expectSubmittedOnce(args.onSubmit, OTHER_LANGUAGE);
  }
);

// Its own instance, which accepts a language the project does not ship and
// leaves the other stories' language alone.
const otherTab = i18next.createInstance();

await otherTab.init({
  ...i18nConfig,
  lng: DEFAULT_LOCALE,
  supportedLngs: false,
});

export const ChangedOutside = meta.story({
  beforeEach: async () => {
    await otherTab.changeLanguage(DEFAULT_LOCALE);
  },
  render: ({languages}) => (
    <I18nextProvider i18n={otherTab}>
      <LanguageSelect languages={languages} />
    </I18nextProvider>
  ),
});

ChangedOutside.test(
  'follows a language changed outside the select',
  async ({args, canvas, userEvent}) => {
    const select = await findSelect(canvas);

    await otherTab.changeLanguage(OTHER_LANGUAGE);
    await waitFor(async () => {
      await expect(select).toHaveValue(OTHER_LANGUAGE);
    });

    await userEvent.selectOptions(select, DEFAULT_LOCALE);

    await expectSubmittedOnce(args.onSubmit, DEFAULT_LOCALE);
  }
);
