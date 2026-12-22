import addonA11y from '@storybook/addon-a11y';
import {definePreview} from '@storybook/react-vite';
import addonMsw from 'msw-storybook-addon';
import storybookReactI18next from 'storybook-react-i18next/preview';
// Storybook internal import: it can change in any upgrade.
import type {AddonTypes} from 'storybook/internal/csf';
import {definePreviewAddon} from 'storybook/internal/csf';
import {DEFAULT_LOCALE} from '~/i18n';
import a11y from './a11y';
import {decorators} from './decorators';
import i18n from './i18next';
import {allModes} from './modes';
import {waitForContent} from './story-scan';
import viewport from './viewport';
import '~/styles/tailwind.css';

export default definePreview({
  addons: [
    addonA11y(),
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-arguments -- the explicit argument is the documented CSF Next wiring
    definePreviewAddon<AddonTypes>(storybookReactI18next),
    addonMsw(),
  ],
  afterEach: waitForContent,
  decorators,
  globalTypes: {
    theme: {
      toolbar: {
        dynamicTitle: true,
        icon: 'circlehollow',
        items: ['light', 'dark'],
        title: 'Theme',
      },
    },
  },
  initialGlobals: {
    locale: DEFAULT_LOCALE,
    locales: {
      en: {left: '🇺🇸', right: 'en', title: 'English'},
    },
    // Storybook reads a global's starting value only from here, never from
    // `globalTypes`.
    theme: 'light',
  },
  // The i18n addon switches language in an effect after the first render, so a
  // play function that queries at once can race it and read English. Loaders
  // finish before render and play, which makes a story's locale deterministic.
  loaders: [
    async ({globals}) => {
      const locale =
        typeof globals.locale === 'string' ? globals.locale : DEFAULT_LOCALE;

      if (i18n.language !== locale) await i18n.changeLanguage(locale);
    },
  ],
  parameters: {
    a11y,
    // Holds a skeleton's moving bar still in snapshots.
    chromatic: {modes: allModes, prefersReducedMotion: 'reduce'},
    controls: {
      expanded: false,
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/,
      },
    },
    i18n,
    layout: 'fullscreen',
    viewport,
  },
});
