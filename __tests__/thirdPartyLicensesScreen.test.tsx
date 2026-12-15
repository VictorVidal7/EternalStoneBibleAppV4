/**
 * R9-554 — the «Licencias de terceros» screen, the real route over
 * `renderRouter` (root Stack with a home and the feature route, as the app's
 * root layout has it), reading the real generated list
 * (`src/data/thirdPartyLicenses.json`).
 *
 * What it must do: say honestly what the list is (the JavaScript components,
 * the native Android libraries and the icon fonts), list every package with its declared
 * license, find one by name, open its license text on tap, mark the ones with
 * no text in the package as such, and close the text with Android back
 * before leaving the screen.
 */
import {Text, BackHandler, Linking, StyleSheet} from 'react-native';
import {MIN_TOUCH_TARGET} from '@lib/a11y/touchTarget';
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
const list = require('../src/data/thirdPartyLicenses.json') as {
  packages: {
    name: string;
    version: string;
    license: string | null;
    licenseTexts: {file: string; hash: string}[];
    noticeTexts: {file: string; hash: string}[];
  }[];
  texts: Record<string, string>;
};

const fonts = require('../src/data/iconFontLicenses.json') as {
  packages: unknown[];
};
const {isApache2Only} = require('../scripts/build-android-licenses') as {
  isApache2Only: (license: string | null | undefined) => boolean;
};
const android = require('../src/data/androidLicenses.json') as {
  packages: ((typeof list.packages)[number] & {
    licenseUrl?: string;
    licenseFrom?: string;
    nativeIn?: string[];
    nativeFrom?: string;
  })[];
  texts: Record<string, string>;
};

const tl = translations.es.thirdPartyLicenses;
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

function search(q: string) {
  fireEvent.changeText(screen.getByLabelText(tl.searchPlaceholder), q);
}

/** The latest hardware-back listener the screen registered. */
function pressAndroidBack(spy: jest.SpyInstance): boolean {
  const calls = spy.mock.calls;
  return (calls[calls.length - 1][1] as () => boolean)();
}

describe('Third-party licenses screen', () => {
  let backSpy: jest.SpyInstance;
  beforeEach(() => {
    backSpy = jest.spyOn(BackHandler, 'addEventListener');
  });
  afterEach(() => backSpy.mockRestore());

  it('says what the list is and counts every package', () => {
    renderApp();
    expect(screen.getByText(tl.title)).toBeTruthy();
    expect(screen.getByText(tl.scopeNote)).toBeTruthy();
    expect(tl.scopeNote).toMatch(/JavaScript/);
    expect(tl.scopeNote).toMatch(/Android/);
    expect(
      screen.getByText(
        tl.countLabel.replace(
          '{{count}}',
          // R9-554 (fuentes): the icon fonts are listed too.
          // R9-554 (Maven): and the native Android libraries.
          String(
            list.packages.length +
              fonts.packages.length +
              android.packages.length,
          ),
        ),
      ),
    ).toBeTruthy();
  });

  it('finds a package by name and shows its license text on tap', () => {
    const pkg = list.packages.find(p => p.name === 'react');
    expect(pkg?.licenseTexts.length).toBeGreaterThan(0);
    const text = list.texts[pkg!.licenseTexts[0].hash];
    renderApp();
    search('react');
    fireEvent.press(
      screen.getByLabelText(`react ${pkg!.version}, ${pkg!.license}`),
    );
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText(`react ${pkg!.version}`)).toBeTruthy();

    // Android back closes the text first (handled: true) and keeps the
    // screen, then a second back is left to the navigator.
    let handled = false;
    act(() => {
      handled = pressAndroidBack(backSpy);
    });
    expect(handled).toBe(true);
    expect(screen.queryByText(text)).toBeNull();
    expect(screen.getByText(tl.scopeNote)).toBeTruthy();
    act(() => {
      handled = pressAndroidBack(backSpy);
    });
    expect(handled).toBe(false);
  });

  it('marks a package with no license file as «sin texto en el paquete»', () => {
    const pkg = list.packages.find(p => p.licenseTexts.length === 0);
    expect(pkg).toBeDefined();
    renderApp();
    search(pkg!.name);
    const label = `${pkg!.name} ${pkg!.version}, ${pkg!.license ?? tl.licenseUndeclared}, ${tl.noText}`;
    fireEvent.press(screen.getByLabelText(label));
    expect(screen.getByText(tl.noTextDetail)).toBeTruthy();
  });

  // H5 (revisión B): a Google SDK carries no license text of its own, but
  // carries `third_party_licenses.txt` as a notice. Its row said «sin texto
  // en el paquete» while its detail showed the notice; now the row, its
  // label and the detail say «solo aviso», and «sin texto» stays for the
  // packages that carry nothing.
  it('tells «con texto», «solo aviso» and «sin texto» apart', () => {
    const noticeOnly = android.packages.find(
      p => p.name === 'com.google.android.gms:play-services-base',
    )!;
    expect(noticeOnly.licenseTexts).toHaveLength(0);
    expect(noticeOnly.noticeTexts.length).toBeGreaterThan(0);
    renderApp();
    search(noticeOnly.name);
    const base = `${noticeOnly.name} ${noticeOnly.version}, ${noticeOnly.license}`;
    expect(screen.queryByLabelText(`${base}, ${tl.noText}`)).toBeNull();
    // (play-services-basement matches the search too: same version, same kind.)
    expect(
      screen.getAllByText(
        `${noticeOnly.version} · ${noticeOnly.license} · ${tl.noticeOnly}`,
      ).length,
    ).toBeGreaterThan(0);
    fireEvent.press(screen.getByLabelText(`${base}, ${tl.noticeOnly}`));
    expect(screen.getByText(tl.noticeOnlyDetail)).toBeTruthy();
    expect(screen.queryByText(tl.noTextDetail)).toBeNull();
    expect(
      screen.getByText(android.texts[noticeOnly.noticeTexts[0].hash]),
    ).toBeTruthy();

    // A package with nothing at all keeps «sin texto en el paquete».
    act(() => {
      pressAndroidBack(backSpy);
    });
    const none = android.packages.find(
      p => p.name === 'com.amazon.device:amazon-appstore-sdk',
    )!;
    expect(none.licenseTexts.length + none.noticeTexts.length).toBe(0);
    search(none.name);
    fireEvent.press(
      screen.getByLabelText(
        `${none.name} ${none.version}, ${none.license}, ${tl.noText}`,
      ),
    );
    expect(screen.getByText(tl.noTextDetail)).toBeTruthy();
    expect(screen.queryByText(tl.noticeOnlyDetail)).toBeNull();
  });

  // H6 (revisión B): `licenseUrl` and `licenseFrom` were in the JSON and
  // nowhere on screen, so Google's and Amazon's own terms were named but
  // could not be read. The detail now shows the URL (a link that opens the
  // browser only for `https:`) and the pom that declared the license.
  it('shows the license URL as a link (https only) and where it was declared', () => {
    const openSpy = jest
      .spyOn(Linking, 'openURL')
      .mockImplementation(async () => true);
    try {
      const terms = android.packages.find(
        p => p.name === 'com.amazon.device:amazon-appstore-sdk',
      )!;
      expect(terms.licenseUrl).toMatch(/^https:/);
      renderApp();
      search(terms.name);
      fireEvent.press(
        screen.getByLabelText(
          `${terms.name} ${terms.version}, ${terms.license}, ${tl.noText}`,
        ),
      );
      expect(screen.getByText(tl.termsLabel)).toBeTruthy();
      fireEvent.press(
        screen.getByLabelText(`${tl.termsLabel} ${terms.licenseUrl}`),
      );
      expect(openSpy).toHaveBeenCalledWith(terms.licenseUrl);
      act(() => {
        pressAndroidBack(backSpy);
      });

      // An `http:` URL is text, not a link; a parent pom is named.
      const guava = android.packages.find(
        p => p.name === 'com.google.guava:guava',
      )!;
      expect(guava.licenseUrl).toMatch(/^http:/);
      expect(guava.licenseFrom).toBeTruthy();
      search(guava.name);
      fireEvent.press(
        screen.getByLabelText(
          `${guava.name} ${guava.version}, ${guava.license}`,
        ),
      );
      expect(screen.getByText(guava.licenseUrl!)).toBeTruthy();
      expect(
        screen.queryByLabelText(`${tl.termsLabel} ${guava.licenseUrl}`),
      ).toBeNull();
      fireEvent.press(screen.getByText(guava.licenseUrl!));
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText(
          tl.licenseFrom.replace('{{from}}', guava.licenseFrom!),
        ),
      ).toBeTruthy();
    } finally {
      openSpy.mockRestore();
    }
  });

  it('splits a field with two URLs (Glide): each one its own line, neither a link', () => {
    const glide = android.packages.find(
      p => p.name === 'com.github.bumptech.glide:glide',
    )!;
    const urls = glide.licenseUrl!.split(' ');
    expect(urls).toHaveLength(2);
    renderApp();
    search(glide.name);
    fireEvent.press(
      screen.getByLabelText(`${glide.name} ${glide.version}, ${glide.license}`),
    );
    for (const url of urls) {
      expect(screen.getByText(url)).toBeTruthy();
      expect(screen.queryByLabelText(`${tl.termsLabel} ${url}`)).toBeNull();
    }
    expect(screen.queryByText(glide.licenseUrl!)).toBeNull();
  });

  it('gives the terms link the minimum touch target (48 dp)', () => {
    const terms = android.packages.find(
      p => p.name === 'com.amazon.device:amazon-appstore-sdk',
    )!;
    renderApp();
    search(terms.name);
    fireEvent.press(
      screen.getByLabelText(
        `${terms.name} ${terms.version}, ${terms.license}, ${tl.noText}`,
      ),
    );
    const link = screen.getByLabelText(`${tl.termsLabel} ${terms.licenseUrl}`);
    expect(
      StyleSheet.flatten(link.props.style).minHeight,
    ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET);
  });

  it('says where the texts come from, in both languages (H4)', () => {
    // S227 (Duet N B6, S227-E); S229 (Duet P M3, B1, B2, B3, B4; the wording
    // of Duet S, reconciled with the agent's).
    // Two kinds of checks. The regexes pin the WORDING of each clause, in
    // both languages. The clauses marked «data» are also checked against the
    // lists at the end. `files`, `fonts`, `origin`, `header`, `title` and
    // `proprietary` pin only the wording: if those cases leave the lists,
    // this stays green.
    const says = {
      es: {
        // data: the C/C++ is compiled into the app (.so files), some of it
        // with npm packages (sqlite in libexpo-sqlite.so), not only inside
        // Android libraries.
        compiled: /el código C\/C\+\+ compilado en ella/,
        // data: some Maven libraries take the license from their parent pom.
        parent: /la que declara cada componente \(o su paquete padre\)/,
        // The C/C++ licenses are read from its files, not declared.
        files: /en el código C\/C\+\+, la que indican sus archivos/,
        // The icon fonts: copied by hand (7 of their texts name no origin),
        // so they go BEFORE «En lo demás» and the clause about titles.
        fonts: /Las fuentes de iconos se agregaron a mano/,
        // The component's repository, or that of the code it comes from:
        // icu (mini_chromium), divsufsort (zstd), boost-context (hermes),
        // protobuf (repackaged by datastore); deduced: cppblog.
        origin:
          /el del componente, o el del código del que proviene o se deduce que proviene/,
        // data: a third source, not a repository (S229 reviewer B1): the
        // Apache 2.0 text copied from another library, only to Apache ones.
        copy: /en algunas licencias Apache 2\.0, de la copia que trae otra biblioteca/,
        // Duet R M-a: a cut of a header is sometimes the whole license
        // (cpufeatures, dtoa…), sometimes only a copyright (sqlite, dav1d…).
        header: /A veces es la cabecera de un archivo de código/,
        // B3: a package's own text names no origin; the others do. Not the
        // icon fonts (7 of their texts name none): said in the clause (Duet R).
        title:
          /Fuera de las fuentes de iconos, si el texto no es del paquete, su título dice de dónde sale/,
        // data: rows without their license text (a notice only, or nothing).
        noText:
          /Si a un componente le falta el texto de su licencia, su fila lo indica/,
        // The 24 Google and Amazon terms (Duet R B3).
        proprietary: /condiciones propias, que no son de código abierto/,
      },
      en: {
        compiled: /the C\/C\+\+ code compiled into it/,
        parent: /the one each component \(or its parent package\) declares/,
        files: /for the C\/C\+\+ code, the one its files indicate/,
        fonts: /The icon fonts were added by hand/,
        origin:
          /the component’s own, or that of the code it comes from or is deduced to come from/,
        copy: /for some Apache 2\.0 licenses, from the copy another library carries/,
        header: /Sometimes it is the header of a source file/,
        title:
          /Except for the icon fonts, if a text is not from the package, its title says where it comes from/,
        noText: /If a component lacks its license text, its row says so/,
        proprietary: /their own terms, which are not open source/,
      },
    };
    const wrong = [
      /el texto que trae|the text it includes/,
      // Not every repository text is of the project at that same version.
      /esa misma versión|that same version/,
      // The C/C++ is not only inside the Android libraries (S229, M3).
      /dentro de ellas|inside them/,
      // AAR and JAR are not «native»: that word is for the C/C++.
      /bibliotecas nativas|native Android libraries/,
      // B3: a package's own text does not say «del paquete».
      /Cada texto dice de dónde viene|Each text says where it comes from/,
      // Duet R M-a: not every cut is «only a notice».
      /solo el aviso de un archivo|only the notice in a source file/,
    ];
    // Every miss at once, so a revert shows all that falls, not the first.
    const misses: string[] = [];
    for (const lang of ['es', 'en'] as const) {
      const note = translations[lang].thirdPartyLicenses.scopeNote;
      // data: the note quotes the label of a package without a license.
      if (
        !note.includes(translations[lang].thirdPartyLicenses.licenseUndeclared)
      )
        misses.push(`${lang} lacks licenseUndeclared`);
      // 121 texts are copies of Apache 2.0, others come from a repository.
      for (const [key, re] of Object.entries({
        ...says[lang],
        apache: /Apache 2\.0/,
      })) {
        if (!re.test(note)) misses.push(`${lang} lacks ${key}`);
      }
      for (const re of wrong) {
        if (re.test(note)) misses.push(`${lang} says ${re}`);
      }
    }
    expect(misses).toEqual([]);

    // What the clauses marked «data» describe, in the lists.
    const native = android.packages.filter(p => p.nativeIn);
    const npmIds = new Set(list.packages.map(p => `${p.name} ${p.version}`));
    const none = (p: (typeof list.packages)[number]) =>
      p.licenseTexts.length === 0 && p.noticeTexts.length === 0;
    expect({
      // compiled: every C/C++ component is inside .so files, and only those.
      soOnly:
        native.length > 0 &&
        native.every(
          p =>
            (p.nativeIn ?? []).length > 0 &&
            (p.nativeIn ?? []).every(f => /\.so$/.test(f)),
        ),
      // compiled: and some of those .so come from an npm package of the list.
      fromNpm: native.some(p => npmIds.has(p.nativeFrom ?? '')),
      // parent: a license taken from the parent package.
      parent: android.packages.some(p => p.licenseFrom),
      // licenseUndeclared: an npm package that declares no license.
      undeclared: list.packages.some(p => p.license === null),
      // copy: there are copies of another library's text, and every one of
      // them is given to a package whose license is an Apache one.
      apacheCopy: (() => {
        const copied = android.packages.filter(p =>
          p.licenseTexts.some(r => / copia de /.test(r.file)),
        );
        return (
          copied.length > 0 &&
          // The generator's own rule 3 (Duet R B4: not «Apache 1.1»).
          copied.every(p => isApache2Only(p.license))
        );
      })(),
      // noText: a notice but not the license text («solo aviso»)…
      noticeOnly: android.packages.some(
        p => p.licenseTexts.length === 0 && p.noticeTexts.length > 0,
      ),
      // …and no text at all, in both lists.
      noneNpm: list.packages.some(none),
      noneAndroid: android.packages.some(none),
    }).toEqual({
      soOnly: true,
      fromNpm: true,
      parent: true,
      undeclared: true,
      apacheCopy: true,
      noticeOnly: true,
      noneNpm: true,
      noneAndroid: true,
    });
  });

  it('says so when nothing matches', () => {
    renderApp();
    search('zzz-no-such-package-zzz');
    expect(screen.getByText(tl.noResults)).toBeTruthy();
    expect(
      screen.getByText(tl.countLabel.replace('{{count}}', '0')),
    ).toBeTruthy();
  });

  it('counts a single match in the singular', () => {
    // A name no other package name or license contains: exactly one match.
    const lower = (s: string | null) => (s ?? '').toLowerCase();
    const unique = list.packages.find(
      p =>
        list.packages.filter(
          o =>
            lower(o.name).includes(lower(p.name)) ||
            lower(o.license).includes(lower(p.name)),
        ).length === 1,
    );
    expect(unique).toBeDefined();
    renderApp();
    search(unique!.name);
    expect(screen.getByText(tl.countLabelOne)).toBeTruthy();
    expect(tl.countLabelOne).not.toMatch(/\{\{/);
  });

  it('has the same keys in English', () => {
    expect(Object.keys(translations.en.thirdPartyLicenses).sort()).toEqual(
      Object.keys(tl).sort(),
    );
  });
});
