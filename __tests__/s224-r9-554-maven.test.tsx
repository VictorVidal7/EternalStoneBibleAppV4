/**
 * R9-554 (Maven) — the «Licencias de terceros» screen also lists the native
 * Android libraries of the release build: `src/data/androidLicenses.json`,
 * written by `scripts/build-android-licenses.js` from the packaging
 * classpath Gradle resolved (`release-artifact-dependencies.xml`), the poms
 * and the `.aar`/`.jar` files. The list itself can't be recomputed here (it
 * needs `android/` and Gradle's cache, outside git): this test pins the
 * generator's pure parts and the committed list's consistency, and that the
 * screen shows it.
 *
 * Lo REAL: the screen over `renderRouter`, the three data files.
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

const {
  parseDependencies,
  localModuleToNpm,
  resolveLicense,
  splitThirdPartyLicenses,
} = require('../scripts/build-android-licenses');
const LicensesScreen = require('../app/features/third-party-licenses').default;

type Ref = {file: string; hash: string};
type Pkg = {
  name: string;
  version: string;
  license: string | null;
  licenseTexts: Ref[];
  noticeTexts: Ref[];
  licenseUrl?: string;
  licenseFrom?: string;
};
type List = {packages: Pkg[]; texts: Record<string, string>};
const android = require('../src/data/androidLicenses.json') as List;
const js = require('../src/data/thirdPartyLicenses.json') as List;
const fonts = require('../src/data/iconFontLicenses.json') as List;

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

// H5 (Tarea K): a package with a notice but no license text of its own is
// «solo aviso», not «sin texto en el paquete».
const rowLabel = (p: Pkg) =>
  `${p.name} ${p.version}, ${p.license ?? tl.licenseUndeclared}` +
  (p.licenseTexts.length > 0
    ? ''
    : p.noticeTexts.length > 0
      ? `, ${tl.noticeOnly}`
      : `, ${tl.noText}`);

describe('R9-554 (Maven) — the generator', () => {
  it('reads only the <package> block (what goes into the APK)', () => {
    const xml = `<dependencies>
  <compile roots="only.compile:lib:1.0@jar">
    <dependency name="only.compile:lib:1.0@jar"/>
  </compile>
  <package roots=":@@:react-native-firebase_app::release,a.b:c:1.2@aar">
    <dependency name=":@@:react-native-firebase_app::release"/>
    <dependency name="a.b:c:1.2@aar"/>
    <dependency name="x.y:z:3.0@jar"/>
  </package>
</dependencies>`;
    expect(parseDependencies(xml)).toEqual({
      maven: ['a.b:c:1.2', 'x.y:z:3.0'],
      local: ['react-native-firebase_app'],
    });
  });

  it('maps both autolinking names of a scoped package', () => {
    const names = new Set([
      '@react-native-firebase/app',
      '@expo/log-box',
      'expo',
    ]);
    expect(localModuleToNpm('react-native-firebase_app', names)).toBe(
      '@react-native-firebase/app',
    );
    expect(localModuleToNpm('expo-log-box', names)).toBe('@expo/log-box');
    expect(localModuleToNpm('expo', names)).toBe('expo');
    expect(localModuleToNpm('missing', names)).toBeNull();
  });

  it('follows the parent pom when a pom declares no license, and says which', () => {
    const poms: Record<string, string> = {
      'g:child:1':
        '<project><parent><groupId>g</groupId><artifactId>parent</artifactId><version>2</version></parent></project>',
      'g:parent:2':
        '<project><licenses><license><name>Apache License, Version 2.0</name><url>https://www.apache.org/licenses/LICENSE-2.0</url></license></licenses></project>',
      'g:own:1':
        '<project><!-- <licenses><license><name>Wrong</name></license></licenses> --><licenses><license><name>MIT</name></license><license><name>BSD</name></license></licenses></project>',
    };
    const read = (c: string) => poms[c] ?? null;
    expect(resolveLicense('g:child:1', read)).toEqual({
      license: 'Apache License, Version 2.0',
      licenseUrl: 'https://www.apache.org/licenses/LICENSE-2.0',
      licenseFrom: 'g:parent:2',
    });
    expect(resolveLicense('g:own:1', read)).toEqual({
      license: 'MIT / BSD',
      licenseUrl: null,
      licenseFrom: null,
    });
    expect(resolveLicense('g:none:1', read).license).toBeNull();
  });

  it("splits Google's third_party_licenses.txt by the byte offsets of its .json", () => {
    const parts = ['Año: texto A\n', 'Texto B'];
    const buf = Buffer.from(parts.join(''), 'utf8');
    const a = Buffer.byteLength(parts[0], 'utf8');
    expect(
      splitThirdPartyLicenses(buf, {
        A: {start: 0, length: a},
        B: {start: a, length: buf.length - a},
      }),
    ).toEqual([
      {component: 'A', text: 'Año: texto A'},
      {component: 'B', text: 'Texto B'},
    ]);
  });
});

describe('R9-554 (Maven) — the committed list', () => {
  const pkgs = android.packages;

  it('is self-consistent: every text is there, untouched, none orphaned', () => {
    const used = new Set<string>();
    for (const p of pkgs) {
      for (const ref of [...p.licenseTexts, ...p.noticeTexts]) {
        used.add(ref.hash);
        const text = android.texts[ref.hash];
        expect([p.name, ref.file, typeof text]).toEqual([
          p.name,
          ref.file,
          'string',
        ]);
        expect(
          createHash('sha256').update(text).digest('hex').slice(0, 12),
        ).toBe(ref.hash);
      }
    }
    expect(Object.keys(android.texts).sort()).toEqual([...used].sort());
  });

  it('lists every library once, with a license from its pom', () => {
    const keys = pkgs.map(p => `${p.name}:${p.version}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(pkgs.length).toBeGreaterThan(200);
    expect(pkgs.filter(p => !p.license)).toEqual([]);
  });

  it("files Google's bundled-component notices as notices, never as the SDK's license", () => {
    for (const p of pkgs) {
      for (const ref of p.licenseTexts) {
        expect([p.name, ref.file]).not.toEqual([
          p.name,
          expect.stringMatching(/third_party_licenses/),
        ]);
      }
    }
    const gms = pkgs.find(
      p => p.name === 'com.google.android.gms:play-services-base',
    )!;
    expect(gms.license).toBe('Android Software Development Kit License');
    expect(gms.licenseTexts).toEqual([]);
    expect(gms.noticeTexts.length).toBeGreaterThan(0);
  });
});

describe('R9-554 (Maven) — on the screen', () => {
  it('counts the Android libraries with the rest', () => {
    renderApp();
    expect(
      screen.getByText(
        tl.countLabel.replace(
          '{{count}}',
          String(
            fonts.packages.length +
              js.packages.length +
              android.packages.length,
          ),
        ),
      ),
    ).toBeTruthy();
  });

  it('finds an Android library and shows its license text', () => {
    const core = android.packages.find(p => p.name === 'androidx.core:core')!;
    renderApp();
    fireEvent.changeText(
      screen.getByLabelText(tl.searchPlaceholder),
      'androidx.core:core',
    );
    fireEvent.press(screen.getByLabelText(rowLabel(core)));
    expect(screen.getByText(`${core.name} ${core.version}`)).toBeTruthy();
    expect(screen.getByText(core.license!)).toBeTruthy();
    expect(
      screen.getAllByText(android.texts[core.licenseTexts[0].hash], exact)
        .length,
    ).toBe(1);
  });

  it("shows a Google SDK's terms by name and its bundled notices", () => {
    const gms = android.packages.find(
      p => p.name === 'com.google.android.gms:play-services-base',
    )!;
    renderApp();
    fireEvent.changeText(
      screen.getByLabelText(tl.searchPlaceholder),
      'play-services-base',
    );
    fireEvent.press(screen.getByLabelText(rowLabel(gms)));
    expect(screen.getByText(gms.license!)).toBeTruthy();
    const first = gms.noticeTexts[0];
    expect(
      screen.getByText(`${tl.noticeHeading} · ${first.file}`),
    ).toBeTruthy();
  });
});
