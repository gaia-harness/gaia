/* eslint-disable canonical/filename-match-exported -- an index module is named by its folder */
import type {ReactNode} from 'react';
import {useState} from 'react';
import type {ThemePreference} from '~/utils/theme';
import {PendingThemeContext} from './pending-theme';

type StateProps = {
  children: ReactNode;
};

const State = ({children}: StateProps) => {
  const [pendingTheme, setPendingTheme] = useState<ThemePreference>();

  return (
    <PendingThemeContext value={{pendingTheme, setPendingTheme}}>
      {children}
    </PendingThemeContext>
  );
};

export default State;
