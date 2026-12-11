/**
 * R9-554 (fuentes) — the «Licencias de terceros» screen also lists the icon
 * fonts shipped through `@expo/vector-icons` whose license text is not in the
 * package: Entypo+ (CC BY-SA 4.0) and Font Awesome 4.7.0, Free 5.15.3 and
 * Free 6.6.0 (SIL OFL 1.1). Their texts live in
 * `src/data/iconFontLicenses.json`, copied verbatim from the sources listed
 * below; this test pins each text byte for byte by its sha256.
 *
 * Lo REAL: the screen over `renderRouter`, both data files.
 */
import {createHash} from 'crypto';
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
const mockLang = {
  language: 'es',
  t: require('@/i18n/translations').translations.es,
  setLanguage: jest.fn(),
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));

const LicensesScreen = require('../app/features/third-party-licenses').default;
const fonts = require('../src/data/iconFontLicenses.json') as {
  packages: {
    name: string;
    version: string;
    license: string;
    licenseTexts: {file: string; hash: string}[];
    noticeTexts: {file: string; hash: string}[];
  }[];
  texts: Record<string, string>;
};

/**
 * sha256 of each source file, as downloaded on 2026-12-10:
 *  - entypo-2020.txt: the 2020 header of https://www.entypo.com
 *    (https://web.archive.org/web/2020id_/http://www.entypo.com/) and the
 *    URLs of the site and of the license.
 *  - fa-4.7.0-aviso.txt: name ID 0 of FontAwesome.ttf and the «## License»
 *    section of https://raw.githubusercontent.com/FortAwesome/Font-Awesome/v4.7.0/README.md
 *  - fa-5.15.3-LICENSE.txt: https://raw.githubusercontent.com/FortAwesome/Font-Awesome/5.15.3/LICENSE.txt
 *  - fa-5-copyright.txt: name ID 0 of FontAwesome5_*.ttf.
 *  - fa-6.6.0-LICENSE.txt: https://raw.githubusercontent.com/FortAwesome/Font-Awesome/6.6.0/LICENSE.txt
 *  - OFL.txt: https://openfontlicense.org/documents/OFL.txt from line 7.
 */
const SHA256: Record<string, string> = {
  'OFL.txt': 'fb755fa3280d1d215a20df2e64fe6a0f75f8208439b11671978214aae60d2997',
  'entypo-2020.txt':
    '88eb49afd6053028fccd922bd3be6793f894491d2b055600e8362453eba86770',
  'fa-4.7.0-aviso.txt':
    '5920b6f41f631f2b6dcf8e31bb2daa5987eefbf1f9e29d79d868b65208db1931',
  'fa-5-copyright.txt':
    '6f863b5a031ed8bb2668f01c32fddeb5b150b0e91bf8664bb8331948d71f6fe8',
  'fa-5.15.3-LICENSE.txt':
    'e779748dfe75e84f974df3c7bc07f842011a100159158b0f1f49b2f2a5a515cb',
  'fa-6.6.0-LICENSE.txt':
    '9b914eae88817d63b576eab5aafde7068c7a1abae125d7cdfb034f1da43a9afc',
};

/** Each font: its row's label, and its texts in the order shown. */
const EXPECTED = [
  {
    label: 'Entypo+, CC-BY-SA-4.0',
    title: 'Entypo+',
    files: ['entypo-2020.txt'],
  },
  {
    label: 'Font Awesome 4.7.0, OFL-1.1',
    title: 'Font Awesome 4.7.0',
    files: ['fa-4.7.0-aviso.txt', 'OFL.txt'],
  },
  {
    label: 'Font Awesome Free 5.15.3, OFL-1.1',
    title: 'Font Awesome Free 5.15.3',
    files: ['fa-5.15.3-LICENSE.txt', 'fa-5-copyright.txt', 'OFL.txt'],
  },
  {
    label: 'Font Awesome Free 6.6.0, OFL-1.1',
    title: 'Font Awesome Free 6.6.0',
    files: ['fa-6.6.0-LICENSE.txt'],
  },
];

const tl = translations.es.thirdPartyLicenses;
const Home = () => <Text>HOME</Text>;
const exact = {normalizer: (s: string) => s};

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

function search(q: string) {
  fireEvent.changeText(screen.getByLabelText(tl.searchPlaceholder), q);
}

const sha256 = (text: string) =>
  createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

describe('R9-554 (fuentes) — Entypo+ y Font Awesome en «Licencias de terceros»', () => {
  it('the JSON holds each source text byte for byte', () => {
    expect(fonts.packages.map(p => p.licenseTexts.map(r => r.file))).toEqual(
      EXPECTED.map(e => e.files),
    );
    for (const p of fonts.packages) {
      for (const ref of p.licenseTexts) {
        expect([ref.file, sha256(fonts.texts[ref.hash])]).toEqual([
          ref.file,
          SHA256[ref.file],
        ]);
        // The generator's hash: the first 12 hex of the text's sha256.
        expect(ref.hash).toBe(SHA256[ref.file].slice(0, 12));
      }
    }
  });

  it.each([
    ['Entypo', EXPECTED.slice(0, 1)],
    ['Font Awesome', EXPECTED.slice(1)],
  ])('finds «%s», opens each one and shows its texts', (query, fontsFound) => {
    for (const font of fontsFound) {
      renderApp();
      search(query);
      fireEvent.press(screen.getByLabelText(font.label));
      expect(screen.getByText(font.title)).toBeTruthy();
      const pkg = fonts.packages.find(
        p => `${p.name} ${p.version}`.trim() === font.title,
      )!;
      for (const ref of pkg.licenseTexts) {
        const shown = screen.getAllByText(fonts.texts[ref.hash], exact);
        expect(shown.length).toBe(1);
        expect(sha256(fonts.texts[ref.hash])).toBe(SHA256[ref.file]);
      }
      screen.unmount();
    }
  });
});
