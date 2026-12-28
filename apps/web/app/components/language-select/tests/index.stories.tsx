import type {ReactNode} from 'react';
import {useEffect} from 'react';
import {I18nextProvider} from 'react-i18next';
import {
  Link,
  useRouteLoaderData,
  UNSAFE_useScrollRestoration as useScrollRestoration,
} from 'react-router';
import i18next from 'i18next';
import {delay, http, HttpResponse} from 'msw';
import {expect, fireEvent, fn, waitFor, within} from 'storybook/test';
import stubs from 'test/stubs';
import preview from '#.storybook/preview';
import {ACTION_PATHS} from '~/action-paths';
import ThemeSwitch from '~/components/theme-switch';
import {Toaster} from '~/components/ui/toast';
import i18nConfig, {DEFAULT_LOCALE} from '~/i18n';
import LanguageSelect from '..';

const OTHER_LANGUAGE = (DEFAULT_LOCALE as string) === 'ja' ? 'en' : 'ja';

type StoryArgs = {
  actionDelayMilliseconds: number;
  /** The URL fragment the story with a root loader starts on. */
  hash?: string;
  languages: string[];
  /**
   * Set to give the story a root loader and a URL carrying `?lng`. The loader
   * answers with the returned language, or the default
   * locale when there is none.
   */
  onLoad?: (url: string) => unknown;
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
  decorators: [
    stubs.reactRouter(({args}) => {
      const {hash = '', onLoad} = args as StoryArgs;

      if (!onLoad) return {};

      return {
        destinations: ['/about'],
        id: 'root',
        initialEntry: `/?lng=${DEFAULT_LOCALE}${hash}`,
        loader: async ({request}) => ({
          language:
            ((await onLoad(request.url)) as string | undefined) ??
            DEFAULT_LOCALE,
        }),
      };
    }),
    stubs.state(),
  ],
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

// Records the component's own writes; `selectOptions` does not go through the
// `value` setter.
const recordWrites = (select: HTMLSelectElement) => {
  const {get, set} = Object.getOwnPropertyDescriptor(
    HTMLSelectElement.prototype,
    'value'
  ) as Required<PropertyDescriptor>;
  const shownByTheApp = fn();

  Object.defineProperty(select, 'value', {
    configurable: true,
    get,
    set: (value: string) => {
      shownByTheApp(value);
      set.call(select, value);
    },
  });

  return shownByTheApp;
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

// The ref sets the value before the select's mount effect runs, as the browser
// does when it restores a form on reload.
export const RestoredValue = meta.story({
  render: ({languages}) => (
    <div
      ref={(node) => {
        const select = node?.querySelector('select');

        if (select) select.value = OTHER_LANGUAGE;
      }}
    >
      <LanguageSelect languages={languages} />
    </div>
  ),
});

RestoredValue.test(
  'shows the language in force over a restored value and saves nothing',
  async ({args, canvas, userEvent}) => {
    const select = await findSelect(canvas);

    await waitFor(async () => {
      await expect(select).toHaveValue(DEFAULT_LOCALE);
    });
    await userEvent.tab();
    await expect(select).toHaveFocus();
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

// Neither of the other two, whatever the default locale is.
const THIRD_LANGUAGE = (DEFAULT_LOCALE as string) === 'fr' ? 'es' : 'fr';

export const ChangedWhileChoosing = ChangedOutside.extend({
  args: {
    actionDelayMilliseconds: SETTLE_MILLISECONDS * 4,
    languages: [DEFAULT_LOCALE, OTHER_LANGUAGE, THIRD_LANGUAGE],
  },
});

ChangedWhileChoosing.test(
  'keeps a choice that is still being saved',
  async ({canvas, userEvent}) => {
    const select = await findSelect(canvas);

    await userEvent.selectOptions(select, THIRD_LANGUAGE);
    await otherTab.changeLanguage(OTHER_LANGUAGE);

    await settle();
    await expect(select).toHaveValue(THIRD_LANGUAGE);
  }
);

ChangedWhileChoosing.test(
  'keeps a keyboard choice that is not committed yet',
  async ({args, canvas, userEvent}) => {
    const select = await findSelect(canvas);

    select.focus();
    await arrowTo(select, THIRD_LANGUAGE);
    await otherTab.changeLanguage(OTHER_LANGUAGE);
    await settle();
    await expect(select).toHaveValue(THIRD_LANGUAGE);
    await userEvent.tab();

    await expectSubmittedOnce(args.onSubmit, THIRD_LANGUAGE);
  }
);

export const LanguageInUrl = meta.story({args: {onLoad: fn()}});

LanguageInUrl.test(
  'reloads without the URL language and shows the loaded one',
  async ({args, canvas, userEvent}) => {
    const select = await findSelect(canvas);

    await userEvent.selectOptions(select, OTHER_LANGUAGE);

    await waitFor(async () => {
      await expect(args.onLoad).toHaveBeenCalledTimes(2);
    });
    await expect(args.onLoad).toHaveBeenLastCalledWith(
      expect.not.stringContaining('lng=')
    );
    await waitFor(async () => {
      await expect(select).toHaveValue(DEFAULT_LOCALE);
    });
  }
);

export const LeftWhileSaving = meta.story({
  args: {actionDelayMilliseconds: SETTLE_MILLISECONDS * 4, onLoad: fn()},
  render: ({languages}) => (
    <>
      <LanguageSelect languages={languages} />
      <Link to="/about">About</Link>
    </>
  ),
});

LeftWhileSaving.test(
  'stays on the page the user moved to during the save',
  async ({args, canvas, userEvent}) => {
    await userEvent.selectOptions(await findSelect(canvas), OTHER_LANGUAGE);
    await userEvent.click(canvas.getByRole('link', {name: 'About'}));
    await canvas.findByText('Navigated to /about');

    await waitFor(async () => {
      await expect(args.onSubmit).toHaveBeenCalledTimes(1);
    });
    await settle();
    await expect(canvas.getByText('Navigated to /about')).toBeInTheDocument();
  }
);

// Holds the save until the test sees the next page start to load.
const saveGate = new EventTarget();

export const PagedWhileSaving = meta.story({
  args: {
    // Only page 2's load with `?lng` hangs, so it is still loading when the save
    // ends.
    onLoad: fn(async (url: string) => {
      if (url.includes('lng=') && url.includes('page=2')) {
        await delay('infinite');
      }
    }),
  },
  beforeEach: ({msw}) => {
    const saveAnswered = new Promise((resolve) => {
      saveGate.addEventListener('answer', resolve, {once: true});
    });

    msw.use(
      http.post(ACTION_PATHS.setLanguage, async () => {
        await saveAnswered;

        return new HttpResponse(null, {headers: {location: '/'}, status: 302});
      })
    );
  },
  render: ({languages}) => (
    <>
      <LanguageSelect languages={languages} />
      <Link to={`/?lng=${DEFAULT_LOCALE}&page=2`}>Next</Link>
    </>
  ),
});

PagedWhileSaving.test(
  'loads the page being opened without the URL language',
  async ({args, canvas, userEvent}) => {
    await userEvent.selectOptions(await findSelect(canvas), OTHER_LANGUAGE);
    await userEvent.click(canvas.getByRole('link', {name: 'Next'}));
    await waitFor(async () => {
      await expect(args.onLoad).toHaveBeenCalledTimes(2);
    });
    // The select's effect has to see the page loading.
    await settle();
    saveGate.dispatchEvent(new Event('answer'));

    await waitFor(async () => {
      await expect(args.onLoad).toHaveBeenLastCalledWith(
        expect.stringMatching(/\/\?page=2$/)
      );
    });
  }
);

// The scrolling `<ScrollRestoration>` does, without the `<script>` it renders,
// which React reports as an error on a client-only render.
const RouterScroll = () => {
  useScrollRestoration();

  return undefined;
};

export const ScrolledWithHash = meta.story({
  args: {hash: '#pricing', onLoad: fn()},
  render: ({languages}) => (
    <>
      <div className="h-96" />
      <LanguageSelect languages={languages} />
      <div className="h-screen" />
      <div id="pricing">Pricing</div>
      <div className="h-screen" />
      <RouterScroll />
    </>
  ),
});

ScrolledWithHash.test(
  'stays where the user scrolled when the URL carries a hash',
  async ({args, canvas, userEvent}) => {
    const select = await findSelect(canvas);

    // The first render scrolls to the hash.
    await settle();
    window.scrollTo(0, 100);
    await userEvent.selectOptions(select, OTHER_LANGUAGE);

    await waitFor(async () => {
      await expect(args.onLoad).toHaveBeenCalledTimes(2);
    });
    await settle();
    await expect(window.scrollY).toBe(100);
  }
);

// Stands in for the root component, which switches i18next to the loaded
// language after its children's effects have run.
const FollowsLoader = ({children}: {children: ReactNode}) => {
  const language = useRouteLoaderData<{language: string}>('root')?.language;

  useEffect(() => {
    void otherTab.changeLanguage(language);
  }, [language]);

  return <I18nextProvider i18n={otherTab}>{children}</I18nextProvider>;
};

export const TwoQuickChoices = ChangedOutside.extend({
  args: {
    actionDelayMilliseconds: SETTLE_MILLISECONDS * 2,
    languages: [DEFAULT_LOCALE, OTHER_LANGUAGE, THIRD_LANGUAGE],
    onLoad: fn(),
    onSubmit: fn(),
  },
  render: ({languages}) => (
    <FollowsLoader>
      <LanguageSelect languages={languages} />
    </FollowsLoader>
  ),
});

TwoQuickChoices.test(
  'never shows the old language while the last choice is being loaded',
  async ({args, canvas, userEvent}) => {
    const select = (await findSelect(canvas)) as HTMLSelectElement;

    // The select can be found before its mount effect has written the current
    // language, and that write must not be recorded.
    await settle();
    const shownByTheApp = recordWrites(select);
    // Slow, so the first save's end renders while the last choice is loading.
    (args.onLoad as ReturnType<typeof fn>).mockImplementation(async () => {
      await delay(SETTLE_MILLISECONDS * 2);

      return (args.onSubmit as ReturnType<typeof fn>).mock
        .lastCall?.[0] as unknown;
    });

    await userEvent.selectOptions(select, OTHER_LANGUAGE);
    // Waits on the switch itself: a slow machine can take longer than any
    // polling window to load and render the last choice.
    const followed = new Promise<void>((resolve) => {
      const handleLanguageChanged = (language: string) => {
        if (language !== THIRD_LANGUAGE) return;

        otherTab.off('languageChanged', handleLanguageChanged);
        resolve();
      };
      otherTab.on('languageChanged', handleLanguageChanged);
    });

    await userEvent.selectOptions(select, THIRD_LANGUAGE);

    await followed;
    await settle();
    await expect(select).toHaveValue(THIRD_LANGUAGE);
    await expect(shownByTheApp).not.toHaveBeenCalledWith(DEFAULT_LOCALE);
  }
);

export const FailedAfterStoredSave = TwoQuickChoices.extend({
  args: {
    actionDelayMilliseconds: 0,
    onLoad: fn(),
    onSubmit: fn(),
  },
});

FailedAfterStoredSave.test(
  'keeps the stored language when the next save fails',
  async ({args, canvas, msw, userEvent}) => {
    const select = (await findSelect(canvas)) as HTMLSelectElement;

    await settle();
    const shownByTheApp = recordWrites(select);
    (args.onLoad as ReturnType<typeof fn>).mockImplementation(async () => {
      await delay(SETTLE_MILLISECONDS * 4);

      return OTHER_LANGUAGE;
    });

    await userEvent.selectOptions(select, OTHER_LANGUAGE);
    // The stored save's data is loading.
    await waitFor(async () => {
      await expect(args.onLoad).toHaveBeenCalledTimes(2);
    });
    msw.use(
      http.post(
        ACTION_PATHS.setLanguage,
        () => new HttpResponse(null, {status: 500})
      )
    );
    await userEvent.selectOptions(select, DEFAULT_LOCALE);

    await waitFor(async () => {
      await expect(select).toHaveValue(OTHER_LANGUAGE);
    });
    await expect(shownByTheApp).not.toHaveBeenCalledWith(DEFAULT_LOCALE);
  }
);

export const FailedWhilePageLoading = meta.story({
  args: {
    onLoad: fn(async (url: string) => {
      if (url.includes('page=2')) await delay('infinite');
    }),
  },
  beforeEach: ({msw}) => {
    msw.use(
      http.post(
        ACTION_PATHS.setLanguage,
        () => new HttpResponse(null, {status: 500})
      )
    );
  },
  render: ({languages}) => (
    <>
      <LanguageSelect languages={languages} />
      <Link to={`/?lng=${DEFAULT_LOCALE}&page=2`}>Next</Link>
    </>
  ),
});

FailedWhilePageLoading.test(
  'shows the language in force while a page is still loading',
  async ({args, canvas, userEvent}) => {
    const select = await findSelect(canvas);

    await userEvent.click(canvas.getByRole('link', {name: 'Next'}));
    await waitFor(async () => {
      await expect(args.onLoad).toHaveBeenCalledTimes(2);
    });
    await userEvent.selectOptions(select, OTHER_LANGUAGE);

    await waitFor(async () => {
      await expect(select).toHaveValue(DEFAULT_LOCALE);
    });
  }
);

export const BothSavesFail = meta.story({
  beforeEach: ({args, msw}) => {
    const fail = async () => {
      await delay(SETTLE_MILLISECONDS * 4);
      args.onSubmit(null);

      return new HttpResponse(null, {status: 500});
    };
    msw.use(
      http.post(ACTION_PATHS.themeSwitch, fail, {once: true}),
      http.post(ACTION_PATHS.setLanguage, fail, {once: true})
    );
  },
  render: ({languages}) => (
    <>
      <ThemeSwitch />
      <LanguageSelect languages={languages} />
      <Toaster />
    </>
  ),
});

BothSavesFail.test(
  'closes every failure message when a later save starts',
  async ({args, canvas, canvasElement, userEvent}) => {
    const select = await findSelect(canvas);

    await userEvent.click(canvas.getByRole('button'));
    await userEvent.selectOptions(select, OTHER_LANGUAGE);

    await waitFor(async () => {
      await expect(args.onSubmit).toHaveBeenCalledTimes(2);
    });
    await waitFor(async () => {
      await expect(select).toHaveValue(DEFAULT_LOCALE);
    });
    await userEvent.selectOptions(select, OTHER_LANGUAGE);

    await waitFor(async () => {
      await expect(
        within(canvasElement.ownerDocument.body).queryAllByText(
          i18next.t('saveFailed', {ns: 'errors'})
        )
      ).toHaveLength(0);
    });
  }
);
