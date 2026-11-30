/**
 * R9-700 — the Mesa's focus re-read of the notes put what the DISK holds on
 * screen without looking at what the 700 ms debounce still held: the text
 * typed since the last pause left the screen, the debounce then wrote it, and
 * screen and disk disagreed (the next keystroke in that section wrote the
 * section of the screen, without those characters).
 *
 * Two ways in, both measured here with `renderRouter` (the real Mesa, the
 * real focus effect of expo-router, the real notes store, the real debounce):
 *
 * - A premium change: `table` is rebuilt with the same passage key
 *   (`isPremium` is one of its dependencies), and the focus effect, keyed on
 *   `table`, ran again with nothing new to read.
 * - A round trip to another screen and back inside the 700 ms (the header's
 *   «Historial» does not flush the drafts, unlike the bank and the pulpit).
 */
import {Text} from 'react-native';
import {router, Stack} from 'expo-router';
import {
  renderRouter,
  act,
  fireEvent,
  screen,
  waitFor,
} from 'expo-router/testing-library';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import PrepTableScreen from '../app/features/prep/index';
import {PremiumProvider, usePremium} from '../src/context/PremiumContext';
import {__resetPrepAccountForTests} from '../src/features/study/prepAccount';
import * as prepNotesStore from '../src/features/study/prepNotesStore';
import {getPrepNotes, savePrepNote} from '../src/features/study/prepNotesStore';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {translations} from '../src/i18n/translations';

jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  };
});
jest.mock('@expo/vector-icons', () => ({
  Ionicons: () => null,
  MaterialCommunityIcons: () => null,
}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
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
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));
jest.mock('expo-print', () => ({
  printToFileAsync: jest.fn(async () => ({uri: 'file://mock-prep.pdf'})),
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));
const mockTheme = {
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
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockVersion = {
  selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));
const mockSheet = {open: jest.fn()};
jest.mock('@context/OfferingSheetContext', () => ({
  useOfferingSheet: () => mockSheet,
}));
jest.mock('@lib/database/originals-download-service', () => ({
  downloadAndImportOriginals: jest.fn(),
  importLocalOriginalsIfPresent: jest.fn(async () => false),
  isOriginalsUpdateAvailable: jest.fn(async () => false),
}));
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    getVerse: jest.fn(async (_b: number, _c: number, v: number) => ({
      text: `Texto del versiculo ${v}`,
    })),
    getChapterVerseCount: jest.fn(async () => 36),
    originalsInstalled: jest.fn(async () => false),
  },
}));
jest.mock('@lib/comparison/VersionComparison', () => ({
  versionComparisonService: {
    getAvailableVersions: jest.fn(async () => []),
    compareVerseRange: jest.fn(async () => []),
  },
}));

const p = translations.es.prepTable;
const KEY = 'John/3/16';
const MESA_URL = '/features/prep?book=John&chapter=3&startVerse=16';
const BIG_IDEA = p.sections.bigIdea.label;
const PULPIT_LABEL = p.pulpitEnterButton;
const HISTORY_FREE = `${translations.es.prepHistory.entryLabel} — ${translations.es.offering.badgeA11y}`;

const SAVED = 'Lo guardado';
const TYPED = 'Lo guardado, y lo tecleado después';

let premium: ReturnType<typeof usePremium>;
function PremiumProbe() {
  premium = usePremium();
  return null;
}

function routes() {
  return {
    _layout: () => (
      <PremiumProvider>
        <PremiumProbe />
        <Stack screenOptions={{headerShown: false}} />
      </PremiumProvider>
    ),
    index: () => <Text>inicio</Text>,
    'features/prep/index': PrepTableScreen,
    'features/prep/history': () => <Text>historial</Text>,
  };
}

async function drain() {
  await act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
}

/** Past the 700 ms debounce (`renderRouter` runs on jest's fake timers). */
async function pastTheDebounce() {
  await act(async () => {
    jest.advanceTimersByTime(900);
  });
  await drain();
}

function bigIdeaOnScreen() {
  return screen.getByLabelText(BIG_IDEA).props.value;
}

async function mountMesaAndType() {
  renderRouter(routes(), {initialUrl: MESA_URL});
  await screen.findByText('Juan 3:16');
  await waitFor(() => expect(bigIdeaOnScreen()).toBe(SAVED));
  await act(async () => {
    fireEvent.changeText(screen.getByLabelText(BIG_IDEA), TYPED);
  });
  // Control: the debounce still holds it.
  expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(SAVED);
}

beforeEach(async () => {
  Object.values(mockToast).forEach(fn => fn.mockClear());
  __resetPrepAccountForTests();
  await AsyncStorage.clear();
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  await savePrepNote(KEY, 'bigIdea', SAVED, undefined, 'expository');
});

afterEach(async () => {
  jest.restoreAllMocks();
  // The premium flag outlives AsyncStorage.clear().
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
});

describe('R9-700 — what the debounce still holds stays on screen', () => {
  it('a premium change re-reads no notes, and the text typed stays', async () => {
    await mountMesaAndType();
    expect(premium.isPremium).toBe(false);
    const getSpy = jest.spyOn(prepNotesStore, 'getPrepNotes');

    await act(async () => {
      await premium.setPremium(true);
    });
    await drain();
    // Control: the screen did take the change (the pulpit is premium).
    await screen.findByLabelText(PULPIT_LABEL);

    // Pre-fix: «Lo guardado» (the re-read put the disk back on screen).
    expect(bigIdeaOnScreen()).toBe(TYPED);
    // Nothing new to read on a premium change: the passage did not move.
    expect(getSpy).not.toHaveBeenCalled();

    await pastTheDebounce();
    // Screen and disk agree.
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(TYPED);
    expect(bigIdeaOnScreen()).toBe(TYPED);
  }, 60000);

  it('away and back inside the 700 ms: the pending save goes out before the re-read', async () => {
    await mountMesaAndType();

    await act(async () => {
      fireEvent.press(screen.getByLabelText(HISTORY_FREE));
    });
    await screen.findByText('historial');
    // Control: «Historial» pushed nothing to the disk on its way out.
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(SAVED);

    const getSpy = jest.spyOn(prepNotesStore, 'getPrepNotes');
    await act(async () => {
      router.back();
    });
    await screen.findByText('Juan 3:16');
    await drain();
    // Control: back on the Mesa, the focus re-read was asked.
    expect(getSpy).toHaveBeenCalledTimes(1);

    // Pre-fix: «Lo guardado» on screen, with the typed text still pending.
    expect(bigIdeaOnScreen()).toBe(TYPED);
    // Pushed, not cancelled (R9-648): on disk before the debounce's time.
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(TYPED);

    await pastTheDebounce();
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(TYPED);
    expect(bigIdeaOnScreen()).toBe(TYPED);
  }, 60000);
});
