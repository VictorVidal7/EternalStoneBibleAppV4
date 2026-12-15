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
 * S225 (downloaded on 2026-12-15, each at the version of its .ttf; the file
 * name says from which repository and tag or commit, all under
 * https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<file>):
 *  - ant-design/ant-design-icons 038764e4…: gitHead of @ant-design/icons-svg 4.4.2.
 *  - outpunk/evil-icons 0ab46b9f…: gitHead of evil-icons 1.10.1.
 *  - zurb/foundation-icon-fonts afed0035…: the repository has no license
 *    file; the text is the header comment of foundation-icons.css (its first
 *    five lines, byte for byte), the only place that names its license.
 *  - google/material-design-icons f7bd4f25…: the commit react-native-vector-icons
 *    downloaded MaterialIcons-Regular.ttf from (byte-identical); it is also
 *    the Apache License 2.0 text that the Material Design Icons license names.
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
  'LICENSE (ant-design/ant-design-icons 038764e4)':
    '5d367fb0a07340571542eb4ee8eb1add62d37b71bad6786a57c2e9a86bf76c70',
  'LICENSE.txt (outpunk/evil-icons 0ab46b9f)':
    '0b1eeb63a858bcbe125c97776711f85347e11661ea58ef3476a753726e18f2b7',
  'LICENSE (feathericons/feather v4.29.2)':
    '308028e93fcf84972523cdf6e616f73168546b4953895f516d01287f16fe7bee',
  'LICENSE (kenangundogan/fontisto v3.0.4)':
    '5a4e7aff65f0b7cb83c0f9b52a9f675a33fb57764e1ecd8f1a706bb4d9ecc6b0',
  'foundation-icons.css, aviso (zurb/foundation-icon-fonts afed0035)':
    '7600fbfff144ed35b866c783aa2496b7a8e9d85475cd130fe9d932ec9f8c4700',
  'LICENSE (ionic-team/ionicons v8.0.8)':
    'c89dabc60b2e4e1a04b33bd7010b5a56bb4725ffe8c00d793a5ae009fbbfebd8',
  'LICENSE (Templarian/MaterialDesign-Webfont v7.4.47)':
    '3bae6305bcaa6d10219b999f65c342034c2d40b1c0e8567fa08605e73ccba829',
  'LICENSE (google/material-design-icons f7bd4f25)':
    '58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd',
  'LICENSE (primer/octicons v19.15.3)':
    '3d8b9d9254e7aa7517ed5abc8df3a4bc230081a613e8e872fb6558e8759c9040',
  'LICENSE.md (thesabbir/simple-line-icons 2.4.1)':
    '976d947830960c57ad2b3c697dc4c835260876553356e257a3cb023620e4f457',
  'LICENSE (samcollins/css-social-buttons v1.1.1)':
    '317b844d63da54f5a3ee85cf72766e11ed3e51be935b484a19e93171c5f2da15',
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

/** S225: the eleven fonts added after those four, in the order of the JSON. */
const S225 = (
  [
    [
      'Ant Design Icons',
      '4.4.2',
      'MIT',
      ['LICENSE (ant-design/ant-design-icons 038764e4)'],
    ],
    [
      'Evil Icons',
      '1.10.1',
      'MIT',
      ['LICENSE.txt (outpunk/evil-icons 0ab46b9f)'],
    ],
    ['Feather', '4.29.2', 'MIT', ['LICENSE (feathericons/feather v4.29.2)']],
    ['Fontisto', '3.0.4', 'MIT', ['LICENSE (kenangundogan/fontisto v3.0.4)']],
    [
      'Foundation Icons',
      '3.0',
      'MIT',
      ['foundation-icons.css, aviso (zurb/foundation-icon-fonts afed0035)'],
    ],
    ['Ionicons', '8.0.8', 'MIT', ['LICENSE (ionic-team/ionicons v8.0.8)']],
    [
      'Material Design Icons',
      '7.4.47',
      'Apache-2.0',
      [
        'LICENSE (Templarian/MaterialDesign-Webfont v7.4.47)',
        'LICENSE (google/material-design-icons f7bd4f25)',
      ],
    ],
    [
      'Material Icons',
      '1.017',
      'Apache-2.0',
      ['LICENSE (google/material-design-icons f7bd4f25)'],
    ],
    ['Octicons', '19.15.3', 'MIT', ['LICENSE (primer/octicons v19.15.3)']],
    [
      'Simple Line Icons',
      '2.4.1',
      'MIT',
      ['LICENSE.md (thesabbir/simple-line-icons 2.4.1)'],
    ],
    [
      'Zocial',
      '1.1.1',
      'MIT',
      ['LICENSE (samcollins/css-social-buttons v1.1.1)'],
    ],
  ] as const
).map(([name, version, license, files]) => ({
  query: name,
  label: `${name} ${version}, ${license}`,
  title: `${name} ${version}`,
  files: [...files],
}));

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
      [...EXPECTED, ...S225].map(e => e.files),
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

  type Font = {label: string; title: string; files: string[]};
  it.each<[string, Font[]]>([
    ['Entypo', EXPECTED.slice(0, 1)],
    ['Font Awesome', EXPECTED.slice(1)],
    ...S225.map((e): [string, Font[]] => [e.query, [e]]),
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
