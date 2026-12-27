import type {KeyboardEventHandler} from 'react';
import {
  startTransition,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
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
import {useSavePreference} from '~/hooks/use-save-preference';
import {LANGUAGES} from '~/languages';

// Native select intentional: this is a non-Conform chrome control, not a form field.
const LANGUAGE_LABELS: Record<string, string> = {en: 'English'};

type LanguageSelectProps = {
  className?: string;
  languages?: readonly string[];
  onChange?: () => void;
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
  const {revalidate} = useRevalidator();
  // `?lng` wins over the cookie in language detection, so a saved choice takes
  // effect only on a URL without it.
  const searchParameters = new URLSearchParams(location.search);
  const hasLanguageParameter = searchParameters.has('lng');
  searchParameters.delete('lng');
  const search =
    hasLanguageParameter ?
      `?${searchParameters.toString()}`.replace(/\?$/, '')
    : location.search;
  const redirectUrl = `${location.pathname}${search}${location.hash}`;
  // Read when a save ends, because the user may have moved to another page.
  const urlToReplaceRef = useRef<string>(undefined);
  useEffect(() => {
    urlToReplaceRef.current =
      hasLanguageParameter && navigation.state === 'idle' ?
        redirectUrl
      : undefined;

    return () => {
      urlToReplaceRef.current = undefined;
    };
  });
  const savePreference = useSavePreference({
    action: actionHref,
    // The action answers a saved language with a redirect.
    isSaved: (response) => response.type === 'opaqueredirect',
    reload: async () => {
      const url = urlToReplaceRef.current;

      return url === undefined ? revalidate() : (
          navigate(url, {preventScrollReset: true, replace: true})
        );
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
  const [storedSaves, setStoredSaves] = useState(0);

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
    if (loadedLanguage && loadedLanguage !== submittedLanguageRef.current) {
      showLanguageInForce();
    }
  });
  useEffect(() => {
    showLoadedLanguage();
  }, [loadedLanguage, storedSaves]);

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

    if (!isSaved || isSyncOwedRef.current) showLanguageInForce();

    if (!isSaved) return;

    // A transition, so the effect runs with the loaded data.
    startTransition(() => setStoredSaves((count) => count + 1));
    onChange?.();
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
