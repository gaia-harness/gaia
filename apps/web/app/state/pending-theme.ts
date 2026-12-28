import {createContext} from 'react';
import type {ThemePreference} from '~/utils/theme';

/** The theme choice being saved, shown before the server has stored it. */
export const PendingThemeContext = createContext<{
  pendingTheme?: ThemePreference;
  setPendingTheme: (theme?: ThemePreference) => void;
}>({setPendingTheme: () => {}});
