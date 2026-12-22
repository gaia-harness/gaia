import type {ReactNode} from 'react';
import {useLayoutEffect} from 'react';
import type {ReactRenderer} from '@storybook/react-vite';
import type {DecoratorFunction} from 'storybook/internal/types';

type ThemeClassProps = {children: ReactNode; isDark: boolean};

// Sets `dark` on <html>, where the app puts it, so the body and anything a
// story portals into it take the theme. It runs as a layout effect because a
// story that renders a whole Document commits its own <html> className, which
// would overwrite a class set before the commit; the effect runs after it and
// before paint.
const ThemeClass = ({children, isDark}: ThemeClassProps) => {
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
  }, [isDark]);

  return <>{children}</>;
};

// The toolbar, a Chromatic mode and the `storybook-dark` Vitest project all set
// the `theme` global.
const ThemeDecorator: DecoratorFunction<ReactRenderer> = (
  storyFn,
  {globals}
) => <ThemeClass isDark={globals.theme === 'dark'}>{storyFn()}</ThemeClass>;

export default ThemeDecorator;
