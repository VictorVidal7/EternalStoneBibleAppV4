/**
 * R9-674 — the pulpit header named the book in the language of the READING
 * version, while the text came from the version the Mesa forwarded
 * (`params.version`): with the Mesa in RVR1960 under a global WEB, «John
 * 3:16-21» over the Spanish text. Now the book name follows the version whose
 * text is on screen, as the Mesa's header does (`loadedLang`, R9-478).
 *
 * Lo REAL: the pulpit screen, the real PremiumProvider, the real prep notes
 * store, `formatPassageLabel` and `christLangForVersion`. Lo sustituido: the
 * bible database (it answers per version), the router params and the reading
 * version (both mutable per case), keep-awake and the theme.
 */
import {render} from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import PulpitModeScreen from '../app/features/prep/pulpit';
import {PremiumProvider} from '../src/context/PremiumContext';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';

// eslint-disable-next-line no-var
var mockParams: Record<string, string | undefined> = {};
// eslint-disable-next-line no-var
var mockSelectedVersion = {id: 'WEB', language: 'en', abbreviation: 'WEB'};
// eslint-disable-next-line no-var
var mockGetVerse: jest.Mock;

// ONE object, like the real `useRouter()` (R9-159): a fresh object per
// render would rebuild every `useCallback` that lists `router`, and a
// handler missing a dependency could never go stale here.
const mockRouter = {back: jest.fn(), push: jest.fn()};
jest.mock('expo-router', () => ({
  // R9-715 — ThemedStatusBar's focus hook; the bar is not under test here.
  useFocusEffect: () => undefined,
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  Stack: {Screen: () => null},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: jest.fn().mockResolvedValue(undefined),
  deactivateKeepAwake: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@lib/database', () => {
  // Each installed version answers with its own text; KJV is not installed.
  mockGetVerse = jest.fn(
    async (_b: number, ch: number, v: number, version: string) =>
      version === 'KJV' ? null : {text: `Texto ${version} ${ch}:${v}`},
  );
  return {
    __esModule: true,
    default: {getVerse: (...a: unknown[]) => mockGetVerse(...a)},
  };
});
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn()},
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {colors: actual.lightColors, isDark: false};
  return {useTheme: () => value};
});
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({selectedVersion: mockSelectedVersion}),
}));
jest.mock('@context/OfferingSheetContext', () => ({
  useOfferingSheet: () => ({open: jest.fn()}),
}));

const PASSAGE = {book: 'John', chapter: '3', startVerse: '16', endVerse: '21'};
const WEB = {id: 'WEB', language: 'en', abbreviation: 'WEB'};
const RVR = {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'};

function renderScreen() {
  return render(
    <PremiumProvider>
      <PulpitModeScreen />
    </PremiumProvider>,
  );
}

beforeEach(async () => {
  mockGetVerse.mockClear();
  await SecureStore.setItemAsync(ENTITLEMENT_CACHE_KEY, 'true');
});

describe('R9-674 — the pulpit header names the book in the language of its text', () => {
  it('the Mesa forwards RVR1960 under a global WEB: «Juan 3:16-21» over the Spanish text', async () => {
    mockSelectedVersion = WEB;
    mockParams = {...PASSAGE, version: 'RVR1960'};
    const r = renderScreen();

    expect((await r.findAllByText(/Texto RVR1960 3:16/)).length).toBe(1);
    expect(r.getByText('Juan 3:16-21')).toBeTruthy();
    expect(r.queryByText('John 3:16-21')).toBeNull();
    r.unmount();
  });

  it('a forwarded version this device lacks (KJV) under a global RVR1960: the label follows KJV, as the Mesa’s does', async () => {
    mockSelectedVersion = RVR;
    mockParams = {...PASSAGE, version: 'KJV'};
    const r = renderScreen();

    expect(await r.findByText('John 3:16-21')).toBeTruthy();
    expect(r.queryByText('Juan 3:16-21')).toBeNull();
    expect(mockGetVerse).toHaveBeenCalledWith(43, 3, 16, 'KJV');
    r.unmount();
  });

  // R9-649 — a version the catalog does not know: `christLangForVersion`
  // fell back to 'en' («John» for a Spanish reader). `bookLangForVersion`
  // falls back to the interface language (mocked 'es' here).
  it('R9-649: a forwarded version outside the catalog under a Spanish interface: «Juan 3:16-21»', async () => {
    mockSelectedVersion = WEB;
    mockParams = {...PASSAGE, version: 'NOPE'};
    const r = renderScreen();

    expect((await r.findAllByText(/Texto NOPE 3:16/)).length).toBe(1);
    expect(r.getByText('Juan 3:16-21')).toBeTruthy();
    expect(r.queryByText('John 3:16-21')).toBeNull();
    r.unmount();
  });

  it('control: no version param (a direct deep link) — text and label follow the reading version', async () => {
    mockSelectedVersion = WEB;
    mockParams = {...PASSAGE};
    const r = renderScreen();

    expect((await r.findAllByText(/Texto WEB 3:16/)).length).toBe(1);
    expect(r.getByText('John 3:16-21')).toBeTruthy();
    r.unmount();
  });
});
