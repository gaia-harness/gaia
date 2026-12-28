import type {KeyboardEventHandler} from 'react';
import {
  startTransition,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import type {NavigateOptions, Path} from 'react-router';
import {useTranslation} from 'react-i18next';
import {
  useHref,
  useLocation,
  useNavigate,
  useNavigation,
  useRevalidator,
  useRouteLoaderData,
} from 'react-router';
import {cn} from 'cn';
import {ACTION_PATHS} from '~/action-paths';
import {NativeSelect, NativeSelectOption} from '~/components/ui/native-select';
import {keepScroll} from '~/hooks/use-keep-scroll';
import {
  getPendingPage,
  hasPendingSubmission,
  useSavePreference,
} from '~/hooks/use-save-preference';
import {LANGUAGES} from '~/languages';

// Native select intentional: this is a non-Conform chrome control, not a form field.
const LANGUAGE_LABELS: Record<string, string> = {en: 'English'};

type LanguageSelectProps = {
  className?: string;
  languages?: readonly string[];
  onChange?: () => void;
};

/** The URL without `?lng`, or undefined when it carries none. */
const removeLanguageParameter = ({hash, pathname, search}: Path) => {
  const searchParameters = new URLSearchParams(search);

  if (!searchParameters.has('lng')) return undefined;

  searchParameters.delete('lng');
  const remaining = `?${searchParameters.toString()}`.replace(/\?$/, '');

  return `${pathname}${remaining}${hash}`;
};

/** `useNavigation` keeps the router's `basename` and `navigate` adds it again. */
const removeBasename = (path: Path, rootHref: string): Path => ({
  ...path,
  pathname: path.pathname.slice(rootHref.replace(/\/$/, '').length) || '/',
});

/** Takes a `useNavigation` location: like the address bar, it keeps the `basename` and a root's trailing slash. */
const isInAddressBar = ({hash, pathname, search}: Path) =>
  `${window.location.pathname}${window.location.search}${window.location.hash}` ===
  `${pathname}${search}${hash}`;

type Replacement = {
  keepsScroll: boolean;
  options: NavigateOptions;
  url: string;
};

const LanguageSelect = ({
  className,
  languages = LANGUAGES,
  onChange,
}: LanguageSelectProps) => {
  const {i18n, t} = useTranslation();

  const actionHref = useHref(ACTION_PATHS.setLanguage);
  const location = useLocation();
  const navigate = useNavigate();
  const navigation = useNavigation();
  const {revalidate, state: revalidationState} = useRevalidator();
  const isPageLoading =
    navigation.state !== 'idle' || revalidationState !== 'idle';
  const rootHref = useHref('/');
  const pendingLocation =
    navigation.location && removeBasename(navigation.location, rootHref);
  // `?lng` wins over the cookie in language detection, so a saved choice takes
  // effect only on a URL without it.
  const urlWithoutLanguage = removeLanguageParameter(location);
  const redirectUrl =
    urlWithoutLanguage ??
    `${location.pathname}${location.search}${location.hash}`;
  // Read when a save ends, because the user may have moved to another page.
  const replacementRef = useRef<Replacement>(undefined);
  useEffect(() => {
    if (navigation.state === 'idle' && urlWithoutLanguage !== undefined) {
      replacementRef.current = {
        keepsScroll: location.hash !== '',
        options: {
          preventScrollReset: true,
          replace: true,
          state: location.state as unknown,
        },
        url: urlWithoutLanguage,
      };
    }

    // A page still loading brings its own `?lng`, so it is loaded again without
    // it. A non-GET submission is left to finish.
    if (
      navigation.state === 'loading' &&
      pendingLocation &&
      (!navigation.formMethod || navigation.formMethod === 'GET')
    ) {
      const url = removeLanguageParameter(pendingLocation);

      if (url !== undefined) {
        replacementRef.current = {
          keepsScroll: false,
          options: {
            // Back and forward change the address before the page loads; a link
            // does not, and replacing then would drop the entry being left.
            replace: isInAddressBar(navigation.location),
            state: navigation.location.state as unknown,
          },
          url,
        };
      }
    }

    return () => {
      replacementRef.current = undefined;
    };
  });
  const isMountedRef = useRef(false);
  useEffect(() => {
    isMountedRef.current = true;

    return () => {
      isMountedRef.current = false;
    };
  }, []);
  // The router scrolls to a `#hash` target even under `preventScrollReset`. It
  // does so in a layout effect, so this passive effect runs after it.
  const scrollToKeepRef = useRef<{top: number; url: string}>(undefined);
  useEffect(() => {
    const kept = scrollToKeepRef.current;
    scrollToKeepRef.current = undefined;

    if (
      kept?.url === `${location.pathname}${location.search}${location.hash}`
    ) {
      window.scrollTo(0, kept.top);
    }
  }, [location]);
  const savePreference = useSavePreference({
    action: actionHref,
    // The action answers a saved language with a redirect.
    isSaved: (response) => response.type === 'opaqueredirect',
    reload: async () => {
      const replacement = replacementRef.current;

      // This select has unmounted, so its `location` is stale: the root knows
      // of a page still loading, and the address bar says where the user is.
      if (!isMountedRef.current) {
        const pendingPage = getPendingPage();
        const url = removeLanguageParameter(
          removeBasename(pendingPage ?? window.location, rootHref)
        );

        // A revalidation lets a form submitted since then finish.
        if (url === undefined || hasPendingSubmission()) return revalidate();

        if (pendingPage) {
          return navigate(url, {
            replace: isInAddressBar(pendingPage),
            state: pendingPage.state as unknown,
          });
        }

        if (window.location.hash !== '') keepScroll(url);

        return navigate(url, {preventScrollReset: true, replace: true});
      }

      if (!replacement) return revalidate();

      const {keepsScroll, options, url} = replacement;

      if (keepsScroll) {
        scrollToKeepRef.current = {top: window.scrollY, url};
      }

      return navigate(url, options);
    },
  });
  const loadedLanguage = useRouteLoaderData<{language?: string}>(
    'root'
  )?.language;
  const formRef = useRef<HTMLFormElement>(null);
  // A closed native select changes value on Arrow keys in Windows browsers, so a
  // keyboard change only stages the choice and Enter or leaving the select
  // commits it (WCAG 3.2.2 On Input). A pointer change is already a committed
  // choice and submits at once.
  const isKeyboardInputRef = useRef(false);
  // The current language updates only after the save and the reload that follows, so
  // a choice is compared against the last one submitted (or the one in force,
  // after a failed save or an outside change), never the current language: that
  // would drop a pick back to it made while a submission is in flight, and an
  // Enter commit followed by leaving the select would submit twice.
  const submittedLanguageRef = useRef(i18n.language);

  const pendingSavesRef = useRef(0);
  const isSyncOwedRef = useRef(false);
  // A save was stored and the page has not rendered its data yet.
  const isStoredSaveUnrenderedRef = useRef(false);
  const [endedSaves, setEndedSaves] = useState(0);

  // Reads the live language: a save can end after the render that started it.
  const showLanguageInForce = () => {
    // An older answer must not overwrite a choice still being saved.
    isSyncOwedRef.current = pendingSavesRef.current > 0;

    if (isSyncOwedRef.current) return;

    const select = formRef.current?.elements.namedItem('language');

    if (!(select instanceof HTMLSelectElement)) return;

    // A keyboard choice still waiting for Enter or blur stays. A value the
    // browser restored, or one picked before hydration, is not a choice.
    const isStaged =
      isKeyboardInputRef.current &&
      select.value !== submittedLanguageRef.current;
    submittedLanguageRef.current = i18n.language;

    if (!isStaged) select.value = i18n.language;
  };

  // A revalidation can bring a language chosen in another tab.
  useEffect(showLanguageInForce, [i18n.language]);

  // A stored choice can load a different language (a blocked cookie), which
  // changes nothing the effect above watches.
  const showLoadedLanguage = useEffectEvent(() => {
    // A save can end before the data it asked for has rendered, and until then
    // the loaded language is still the old one.
    if (isPageLoading) return;

    isStoredSaveUnrenderedRef.current = false;

    // i18next follows the loaded language after this effect, and the effect
    // above then shows it. Reading it now would show the old one.
    if (loadedLanguage && loadedLanguage !== i18n.language) return;

    if (
      isSyncOwedRef.current ||
      (loadedLanguage && loadedLanguage !== submittedLanguageRef.current)
    ) {
      showLanguageInForce();
    }
  });
  useEffect(() => {
    showLoadedLanguage();
  }, [endedSaves, isPageLoading, loadedLanguage]);

  // A single configured language offers nothing to switch, so render nothing.
  // The switcher appears once a second locale is added (LANGUAGES grows via the
  // add-locale runbook).
  if (languages.length <= 1) return undefined;

  const options = languages.map((value) => ({
    label: LANGUAGE_LABELS[value] ?? value,
    value,
  }));

  const submitLanguage = async () => {
    const form = formRef.current;

    if (!form) return;

    const selectedLanguage = String(new FormData(form).get('language'));

    if (selectedLanguage === submittedLanguageRef.current) return;

    submittedLanguageRef.current = selectedLanguage;
    pendingSavesRef.current += 1;
    const isSaved = await savePreference(new FormData(form));
    pendingSavesRef.current -= 1;

    if (isSaved) isStoredSaveUnrenderedRef.current = true;
    // Until the stored save's data renders, the current language is still the old one.
    else if (isStoredSaveUnrenderedRef.current) isSyncOwedRef.current = true;
    // Now, not in the effect, which waits for a page that is still loading.
    else showLanguageInForce();

    // A transition, so this does not render ahead of data that has already loaded.
    startTransition(() => setEndedSaves((count) => count + 1));

    if (isSaved) onChange?.();
  };

  const handleChangeLanguageForm = async () => {
    if (isKeyboardInputRef.current) return;

    await submitLanguage();
  };

  const handleKeyDownSelect: KeyboardEventHandler<HTMLSelectElement> = async (
    event
  ) => {
    isKeyboardInputRef.current = true;

    if (event.key === 'Enter') await submitLanguage();
  };

  const handleBlurSelect = async () => {
    await submitLanguage();
  };

  const handlePointerDownSelect = () => {
    isKeyboardInputRef.current = false;
  };

  return (
    <form
      ref={formRef}
      action={actionHref}
      className={cn('flex-none', className)}
      method="POST"
      onChange={handleChangeLanguageForm}
    >
      <input name="redirectUrl" type="hidden" value={redirectUrl} />
      <NativeSelect
        aria-label={t('language')}
        defaultValue={i18n.language}
        name="language"
        onBlur={handleBlurSelect}
        onKeyDown={handleKeyDownSelect}
        onPointerDown={handlePointerDownSelect}
        size="sm"
      >
        {options.map(({label, value}) => (
          <NativeSelectOption key={value} value={value}>
            {label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </form>
  );
};

export default LanguageSelect;
