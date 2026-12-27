import {use, useSyncExternalStore} from 'react';
import {PendingThemeContext} from '~/state/pending-theme';
import {useOptionalRequestInfo} from '~/utils/request-info';
import type {ThemePreference} from '~/utils/theme';
import type {Theme} from '~/utils/theme.server';

const COLOR_SCHEME_QUERY = '(prefers-color-scheme: dark)';

const subscribeToColorScheme = (onChange: () => void): (() => void) => {
  const query = window.matchMedia(COLOR_SCHEME_QUERY);
  query.addEventListener('change', onChange);

  return () => {
    query.removeEventListener('change', onChange);
  };
};

const getColorSchemeSnapshot = (): Theme =>
  window.matchMedia(COLOR_SCHEME_QUERY).matches ? 'dark' : 'light';

const getColorSchemeServerSnapshot = (): undefined => undefined;

export const useSystemTheme = (): Theme | undefined =>
  useSyncExternalStore<Theme | undefined>(
    subscribeToColorScheme,
    getColorSchemeSnapshot,
    getColorSchemeServerSnapshot
  );

export const useOptimisticThemeMode = (): ThemePreference | undefined =>
  use(PendingThemeContext).pendingTheme;

export const useOptionalTheme = (): Theme | undefined => {
  const requestInfo = useOptionalRequestInfo();
  const optimisticMode = useOptimisticThemeMode();
  const systemTheme = useSystemTheme();

  if (optimisticMode) {
    return optimisticMode === 'system' ? systemTheme : optimisticMode;
  }

  return requestInfo?.userPreferences.theme ?? systemTheme;
};
