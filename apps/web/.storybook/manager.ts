import {addons} from 'storybook/manager-api';
import {themes} from 'storybook/theming';

const storybookBrandOptions = {
  brandTarget: '_blank',
  brandTitle: 'GAIA',
  brandUrl: 'https://docs.gaiaharness.com/',
};

// `themes.normal` follows the system's light or dark setting.
addons.setConfig({theme: {...themes.normal, ...storybookBrandOptions}});
