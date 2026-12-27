import type {SubmitEventHandler} from 'react';
import {use} from 'react';
import {useTranslation} from 'react-i18next';
import {useHref} from 'react-router';
import {Monitor, Moon, Sun} from 'lucide-react';
import type {LucideIcon} from 'lucide-react';
import {ACTION_PATHS} from '~/action-paths';
import {Button} from '~/components/ui/button';
import {useSavePreference} from '~/hooks/use-save-preference';
import {useOptimisticThemeMode} from '~/hooks/use-theme';
import {PendingThemeContext} from '~/state/pending-theme';
import type {ThemePreference} from '~/utils/theme';
import type {Theme} from '~/utils/theme.server';

export type ThemeSwitchProps = {
  userPreference?: Theme;
};

const NEXT_MODE = {
  dark: 'system',
  light: 'dark',
  system: 'light',
} as const satisfies Record<ThemePreference, ThemePreference>;

const ICONS = {
  dark: Moon,
  light: Sun,
  system: Monitor,
} as const satisfies Record<ThemePreference, LucideIcon>;

const LABEL_KEYS = {
  dark: 'useSystemTheme',
  light: 'enableDarkMode',
  system: 'enableLightMode',
} as const satisfies Record<ThemePreference, string>;

const ThemeSwitch = ({userPreference}: ThemeSwitchProps) => {
  const {t} = useTranslation('common', {keyPrefix: 'theme'});
  const {setPendingTheme} = use(PendingThemeContext);
  const optimisticMode = useOptimisticThemeMode();

  const mode = optimisticMode ?? userPreference ?? 'system';
  const next = NEXT_MODE[mode];
  const ThemeIcon = ICONS[mode];
  const actionHref = useHref(ACTION_PATHS.themeSwitch);
  const savePreference = useSavePreference({
    action: actionHref,
    setPending: (isPending) => {
      setPendingTheme(isPending ? next : undefined);
    },
  });

  const handleSubmitTheme: SubmitEventHandler<HTMLFormElement> = async (
    event
  ) => {
    event.preventDefault();
    await savePreference(new FormData(event.currentTarget));
  };

  return (
    <form action={actionHref} method="POST" onSubmit={handleSubmitTheme}>
      <input name="theme" type="hidden" value={next} />
      <Button
        aria-label={t(LABEL_KEYS[mode])}
        size="icon"
        type="submit"
        variant="ghost"
      >
        <ThemeIcon aria-hidden={true} />
      </Button>
    </form>
  );
};

export default ThemeSwitch;
