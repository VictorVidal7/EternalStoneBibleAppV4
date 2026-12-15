/**
 * R9-554 (b), decided by Victor in session 225: the «Licencias de terceros»
 * screen lists 24 libraries whose terms are NOT open source (Google 23,
 * Amazon 1: `src/data/androidLicenses.json`), so its header can't say
 * «Software de código abierto». It says «Licencias y avisos» /
 * «Licenses and notices», which is true of every row.
 *
 * Lo REAL: the screen over `renderRouter`, the translations, the data file.
 */
import {Text} from 'react-native';
import {Stack, router} from 'expo-router';
import {renderRouter, act, screen} from 'expo-router/testing-library';
import {translations} from '@/i18n/translations';

jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  };
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
const mockColors = new Proxy({}, {get: () => '#123456'});
const mockTheme = {
  isDark: false,
  colors: mockColors,
  gradient: {headerColors: ['#000', '#111']},
  highContrast: false,
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('@/i18n/translations').translations.es,
  setLanguage: jest.fn(),
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));

const LicensesScreen = require('../app/features/third-party-licenses').default;
const android = require('../src/data/androidLicenses.json') as {
  packages: {license: string | null}[];
};

const Home = () => <Text>HOME</Text>;

function renderApp() {
  renderRouter(
    {
      _layout: () => <Stack screenOptions={{headerShown: false}} />,
      index: Home,
      'features/third-party-licenses': LicensesScreen,
    },
    {initialUrl: '/'},
  );
  act(() => router.push('/features/third-party-licenses'));
}

describe('R9-554 (b) — the header does not call everything open source', () => {
  it('the list does include terms that are not open source (the premise)', () => {
    const own = android.packages.filter(p =>
      /Software Development Kit License|Terms of Service|Program Materials License/.test(
        p.license ?? '',
      ),
    );
    expect(own.length).toBeGreaterThan(0);
  });

  it('says «Licencias y avisos» / «Licenses and notices» in both languages', () => {
    expect(translations.es.thirdPartyLicenses.subtitle).toBe(
      'Licencias y avisos',
    );
    expect(translations.en.thirdPartyLicenses.subtitle).toBe(
      'Licenses and notices',
    );
  });

  it('shows it on the screen, and not «Software de código abierto»', () => {
    renderApp();
    expect(screen.getByText('Licencias y avisos')).toBeTruthy();
    expect(screen.queryByText('Software de código abierto')).toBeNull();
  });
});
