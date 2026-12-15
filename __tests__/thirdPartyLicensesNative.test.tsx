/**
 * Tarea K (campos nuevos) — the Android list will carry, per package, the
 * .so files its C/C++ code ships in (`nativeIn`) and where that code comes
 * from (`nativeFrom`). The JSON does not have them yet, so this file mocks
 * `src/data/androidLicenses.json` with made-up packages and pins that the
 * detail shows them, in both languages, and shows nothing when they are
 * absent.
 */
import {Text} from 'react-native';
import {Stack, router} from 'expo-router';
import {
  renderRouter,
  act,
  fireEvent,
  screen,
} from 'expo-router/testing-library';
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
const mockLang: {language: string; t: unknown; setLanguage: jest.Mock} = {
  language: 'es',
  t: require('@/i18n/translations').translations.es,
  setLanguage: jest.fn(),
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));

// Made-up packages: the real JSON has no `nativeIn` / `nativeFrom` yet.
jest.mock('../src/data/androidLicenses.json', () => ({
  packages: [
    {
      name: 'test.fake:native-both',
      version: '1.0.0',
      license: 'MIT',
      licenseTexts: [{file: 'LICENSE', hash: 'fakehash0001'}],
      noticeTexts: [],
      nativeIn: ['libfakea.so', 'libfakeb.so'],
      nativeFrom: 'fakelib 2.3 (zlib)',
    },
    {
      name: 'test.fake:native-libs',
      version: '1.0.0',
      license: 'MIT',
      licenseTexts: [{file: 'LICENSE', hash: 'fakehash0001'}],
      noticeTexts: [],
      nativeIn: ['libfakec.so'],
    },
    {
      name: 'test.fake:native-dollar',
      version: '1.0.0',
      license: 'MIT',
      licenseTexts: [{file: 'LICENSE', hash: 'fakehash0001'}],
      noticeTexts: [],
      nativeIn: ['libfaked.so'],
      nativeFrom: "odd $& and $1 and $$ and $' in the data",
    },
    {
      name: 'test.fake:native-none',
      version: '1.0.0',
      license: 'MIT',
      licenseTexts: [{file: 'LICENSE', hash: 'fakehash0001'}],
      noticeTexts: [],
    },
  ],
  texts: {fakehash0001: 'FAKE LICENSE TEXT'},
}));

const LicensesScreen = require('../app/features/third-party-licenses').default;

const Home = () => <Text>HOME</Text>;

function openPackage(lang: 'es' | 'en', name: string) {
  const tl = translations[lang].thirdPartyLicenses;
  mockLang.language = lang;
  mockLang.t = translations[lang];
  renderRouter(
    {
      _layout: () => <Stack screenOptions={{headerShown: false}} />,
      index: Home,
      'features/third-party-licenses': LicensesScreen,
    },
    {initialUrl: '/'},
  );
  act(() => router.push('/features/third-party-licenses'));
  fireEvent.changeText(screen.getByLabelText(tl.searchPlaceholder), name);
  fireEvent.press(screen.getByLabelText(`${name} 1.0.0, MIT`));
  expect(screen.getByText('FAKE LICENSE TEXT')).toBeTruthy();
}

describe('Third-party licenses — native code (nativeIn, nativeFrom)', () => {
  it('lists the .so files and where the code comes from (es)', () => {
    openPackage('es', 'test.fake:native-both');
    expect(
      screen.getByText(
        'Código C/C++ incluido en libfakea.so, libfakeb.so (de fakelib 2.3 (zlib))',
      ),
    ).toBeTruthy();
  });

  it('lists the .so files and where the code comes from (en)', () => {
    openPackage('en', 'test.fake:native-both');
    expect(
      screen.getByText(
        'C/C++ code included in libfakea.so, libfakeb.so (from fakelib 2.3 (zlib))',
      ),
    ).toBeTruthy();
  });

  it('lists the .so files alone when there is no nativeFrom', () => {
    openPackage('es', 'test.fake:native-libs');
    expect(
      screen.getByText('Código C/C++ incluido en libfakec.so'),
    ).toBeTruthy();
  });

  it('keeps a $ in the data as it is (no replacement patterns)', () => {
    openPackage('es', 'test.fake:native-dollar');
    const tl = translations.es.thirdPartyLicenses;
    expect(
      screen.getByText(
        tl.nativeInFrom
          .split('{{libs}}')
          .join('libfaked.so')
          .split('{{from}}')
          .join("odd $& and $1 and $$ and $' in the data"),
      ),
    ).toBeTruthy();
  });

  it('says nothing about native code when the package carries none', () => {
    openPackage('es', 'test.fake:native-none');
    expect(screen.queryByText(/C\/C\+\+/)).toBeNull();
  });
});
