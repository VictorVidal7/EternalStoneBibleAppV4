/**
 * R9-450 — the Mesa's PDF follows the INTERFACE language, measured on the
 * real screen: `handleSelectExportFormat` hands `language` to
 * `buildPrepHtml`. The builder itself is unit-tested in prepPdf.test.ts;
 * this file pins the wire. The Bible version stays Spanish (RVR1960) in both
 * cases, so a wire that passed the VERSION's language would fail the English
 * case, and a fixed `'en'` would fail the Spanish control.
 *
 * Not covered here, on purpose: the nine questions of the discussion guide
 * (content, not interface text). Their English list is pinned, word for
 * word, in prepPdf.test.ts.
 */
import {render, waitFor, fireEvent} from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import Purchases from 'react-native-purchases';
import PrepTableScreen from '../app/features/prep/index';
import {PremiumProvider} from '../src/context/PremiumContext';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {__resetForTests} from '../src/lib/offering/offeringService';
import {translations} from '../src/i18n/translations';

const mockPurchases = Purchases as unknown as {
  __setCustomerInfo: (info: unknown) => void;
  __reset: () => void;
};

// ONE object, like the real `useRouter()` (R9-159): a fresh object per
// render would rebuild every `useCallback` that lists `router`, and a
// handler missing a dependency could never go stale here.
const mockRouter = {push: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => {
  const ReactActual = require('react');
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => ({
      book: 'John',
      chapter: '3',
      startVerse: '16',
      version: 'RVR1960',
    }),
    // Tanda 4 — the screen now uses this for a narrow notes-only refresh on
    // refocus; a dependency-aware stand-in (mirrors prepSeriesListScreen's
    // own mock) is enough for these tests, which don't exercise refocus.
    useFocusEffect: (cb: () => void) => ReactActual.useEffect(cb, [cb]),
    Stack: {Screen: () => null},
  };
});

jest.mock('@expo/vector-icons', () => ({
  Ionicons: () => null,
  // The Markdown format toolbar next to each section's note input renders
  // MaterialCommunityIcons — stub it the same no-op way as Ionicons above.
  MaterialCommunityIcons: () => null,
}));

jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));

jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn()},
}));

const mockToast = {
  success: jest.fn(),
  error: jest.fn(),
  warning: jest.fn(),
  info: jest.fn(),
  show: jest.fn(),
};
jest.mock('@context/ToastContext', () => ({
  useToast: () => mockToast,
}));

jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));

const mockPrintToFile = jest.fn(async (_options: {html: string}) => ({
  uri: 'file://mock-prep.pdf',
}));
jest.mock('expo-print', () => ({
  printToFileAsync: (...args: unknown[]) =>
    (mockPrintToFile as (...a: unknown[]) => unknown)(...args),
}));

const mockIsAvailable = jest.fn(async () => true);
const mockShareAsync = jest.fn(
  async (_uri: string, _options: {mimeType: string; dialogTitle: string}) =>
    undefined,
);
jest.mock('expo-sharing', () => ({
  isAvailableAsync: (...args: unknown[]) =>
    (mockIsAvailable as (...a: unknown[]) => unknown)(...args),
  shareAsync: (...args: unknown[]) =>
    (mockShareAsync as (...a: unknown[]) => unknown)(...args),
}));

jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {
      background: '#000000',
      card: '#111111',
      border: '#222222',
      primary: '#6366f1',
      primaryDark: '#4338ca',
      text: '#ffffff',
      textSecondary: '#cccccc',
      textTertiary: '#999999',
    },
  }),
}));

let mockLanguage: 'es' | 'en' = 'es';
jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: mockLanguage,
    t: require('../src/i18n/translations').translations[mockLanguage],
  }),
}));

jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  }),
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
}));

const mockOpenOfferingSheet = jest.fn();
jest.mock('../src/context/OfferingSheetContext', () => ({
  useOfferingSheet: () => ({open: mockOpenOfferingSheet}),
}));

// Imported unconditionally by the screen (only actually called once
// premium); mocked here so the real expo-file-system-backed module never
// loads, same precaution as the other prep-table test files.
jest.mock('@lib/database/originals-download-service', () => ({
  downloadAndImportOriginals: jest.fn(),
  importLocalOriginalsIfPresent: jest.fn(async () => false),
  isOriginalsUpdateAvailable: jest.fn(async () => false),
}));

jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    getVerse: jest.fn(async (_b: number, _c: number, v: number) => ({
      text: `Texto del versículo ${v}`,
    })),
    getChapterVerseCount: jest.fn(async () => 36),
  },
}));

// T8.4.3 — the screen always mounts a "Comparar versiones" section too;
// stub it here so this file (unrelated to that feature) never touches the
// real SQLite-backed service, same precaution as prepTableScreenPremium.test.tsx.
jest.mock('@lib/comparison/VersionComparison', () => ({
  versionComparisonService: {
    getAvailableVersions: jest.fn(async () => []),
    compareVerseRange: jest.fn(async () => []),
  },
}));

async function exportDiscussionGuide(lang: 'es' | 'en') {
  mockLanguage = lang;
  const p = translations[lang].prepTable;
  __resetForTests();
  mockPurchases.__reset();
  mockPrintToFile.mockClear();
  await SecureStore.setItemAsync(ENTITLEMENT_CACHE_KEY, 'true');
  const {findByLabelText, findByText} = render(
    <PremiumProvider>
      <PrepTableScreen />
    </PremiumProvider>,
  );
  fireEvent.press(await findByLabelText(p.exportPdfLabel));
  fireEvent.press(await findByText(p.exportFormatDiscussionLabel));
  await waitFor(() => expect(mockPrintToFile).toHaveBeenCalledTimes(1));
  const html = mockPrintToFile.mock.calls[0][0].html;
  return {
    lang: html.split('<html lang="')[1]?.split('"')[0],
    stages: html
      .split('<h2>')
      .slice(1)
      .map((part: string) => part.split('</h2>')[0]),
  };
}

describe('R9-450 — the Mesa PDF follows the interface language', () => {
  afterEach(() => {
    mockLanguage = 'es';
  });

  it('interface in English (Bible version in Spanish): English document and stage headings', async () => {
    expect(await exportDiscussionGuide('en')).toEqual({
      lang: 'en',
      stages: ['Observation', 'Interpretation', 'Application'],
    });
  });

  it('control — interface in Spanish: Spanish document and stage headings', async () => {
    expect(await exportDiscussionGuide('es')).toEqual({
      lang: 'es',
      stages: ['Observación', 'Interpretación', 'Aplicación'],
    });
  });
});
