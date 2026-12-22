import resources, {LANGUAGES} from '~/languages';

export const DEFAULT_LOCALE = 'en';

const i18n = {
  defaultNS: 'common',
  fallbackLng: DEFAULT_LOCALE,
  fallbackNS: ['common'],
  interpolation: {escapeValue: false},
  lowerCaseLng: true,
  react: {useSuspense: false},
  resources,
  returnNull: false,
  showSupportNotice: false,
  supportedLngs: LANGUAGES,
};

export default i18n;
