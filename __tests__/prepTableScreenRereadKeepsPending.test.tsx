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

const KEY2 = 'John/3/16-17';
const RANGE_SAVED = 'Lo guardado del rango';

/**
 * The Mesa on 3:16, and the range moved to 3:16-17 with its `load()` held at
 * its first read: the focus re-read (keyed on the passage) has painted the
 * range's notes, and the range's load has not landed. Returns the release.
 */
async function moveTheRangeWithItsLoadHeld() {
  await savePrepNote(KEY2, 'bigIdea', RANGE_SAVED, undefined, 'expository');
  renderRouter(routes(), {initialUrl: MESA_URL});
  await screen.findByText('Juan 3:16');
  await waitFor(() => expect(bigIdeaOnScreen()).toBe(SAVED));
  const db = require('@lib/database').default;
  let release!: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  let loadAsked = false;
  let loadResumed = false;
  db.getChapterVerseCount.mockImplementationOnce(async () => {
    loadAsked = true;
    await held;
    loadResumed = true;
    return 36;
  });
  await act(async () => {
    router.setParams({endVerse: '17'} as never);
  });
  await drain();
  // Control: the window. The header is the range's, the focus re-read
  // painted its notes, and the range's load is still held.
  expect(screen.getByText('Juan 3:16-17')).toBeTruthy();
  expect(bigIdeaOnScreen()).toBe(RANGE_SAVED);
  expect(loadAsked).toBe(true);
  expect(loadResumed).toBe(false);
  return {
    releaseTheLoad: async () => {
      // Control (before): the passage card still lists 3:16 alone.
      expect(screen.queryByText('17 Texto del versiculo 17')).toBeNull();
      await act(async () => {
        release();
      });
      await drain();
      expect(loadResumed).toBe(true);
      // Control: the range's load landed (it puts verse 17 on the card).
      await screen.findByText('17 Texto del versiculo 17');
      await drain();
    },
  };
}

describe('R9-168 — the focus re-read files its notes under its own passage', () => {
  it('a keystroke on the range it painted, before the range’s load lands, is saved under the range', async () => {
    const {releaseTheLoad} = await moveTheRangeWithItsLoadHeld();
    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(BIG_IDEA),
        `${RANGE_SAVED}, y una tecla`,
      );
    });
    await pastTheDebounce();
    // With the re-read keeping the key that was there (3:16's): the range's
    // text and the keystroke, under 3:16.
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(SAVED);
    expect((await getPrepNotes(KEY2)).sections.bigIdea).toBe(
      `${RANGE_SAVED}, y una tecla`,
    );
    await releaseTheLoad();
  }, 60000);
});

describe('R9-713 — a load that lands late does not undo what was typed', () => {
  it('a keystroke on the range the focus re-read painted stays, on screen and on disk, when the range’s load lands', async () => {
    const {releaseTheLoad} = await moveTheRangeWithItsLoadHeld();
    const typed = `${RANGE_SAVED} +`;
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), typed);
    });
    // Control: the debounce still holds it (the load will read the disk
    // without it).
    expect((await getPrepNotes(KEY2)).sections.bigIdea).toBe(RANGE_SAVED);

    await releaseTheLoad();
    // Pre-fix: «Lo guardado del rango» (the load's read, from before the
    // keystroke, put back on screen).
    expect(bigIdeaOnScreen()).toBe(typed);

    // One more keystroke, over what the screen shows.
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), `${typed} y`);
    });
    await pastTheDebounce();
    // Pre-fix: «Lo guardado del rango y» (the « +» gone from the disk too).
    expect((await getPrepNotes(KEY2)).sections.bigIdea).toBe(`${typed} y`);
    expect(bigIdeaOnScreen()).toBe(`${typed} y`);
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(SAVED);
  }, 60000);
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
