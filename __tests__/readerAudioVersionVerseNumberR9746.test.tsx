/**
 * R9-746 — switching the reading version mid-listen keeps the SAME verse
 * number, not the same index.
 *
 * The engine's position is an index into the chapter it holds. Two versions
 * can number a chapter differently: in the bundled data (`bible-seed.db`)
 * RVR1960 has Acts 8:37 and WEB does not (40 vs 39 rows). Carrying the index
 * across the switch moved the voice: on 8:38 in RVR1960 (index 37), WEB's
 * index 37 is 8:39, so 8:38 was never read; back the other way, WEB 8:38
 * (index 36) landed on RVR1960 8:37 and the verse already heard repeated.
 *
 * Lo REAL: the reader screen and its version re-sync effect,
 * AudioPlayerProvider (`loadChapter` tags the live version, `goToVerse`,
 * `play`). Lo sustituido: expo-speech, the SQLite layer (rows numbered as in
 * `bible-seed.db`), premium (on), the reader's sheets and the contexts this
 * behaviour does not read. Scaffold: `immersiveListenVersionSwitchR9743`.
 */
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import * as Speech from 'expo-speech';
import AsyncStorage from '@react-native-async-storage/async-storage';

type Version = {
  id: string;
  language: string;
  name: string;
  abbreviation: string;
};

const RVR: Version = {
  id: 'RVR1960',
  language: 'es',
  name: 'RVR1960',
  abbreviation: 'RVR1960',
};
const WEB: Version = {
  id: 'WEB',
  language: 'en',
  name: 'WEB',
  abbreviation: 'WEB',
};

// eslint-disable-next-line no-var
var mockState: {version: Version; params: {book: string; chapter: string}} = {
  version: RVR,
  params: {book: 'Hechos', chapter: '8'},
};

// Acts 8 as `bible-seed.db` numbers it: RVR1960 1..40, WEB 1..40 without 37.
const mockGetChapter = jest.fn(
  async (bookId: number, chapter: number, version: string) =>
    Array.from({length: 40}, (_, i) => i + 1)
      .filter(v => !(version === 'WEB' && v === 37))
      .map(v => ({
        id: v,
        bookNumber: bookId,
        book: version === 'WEB' ? 'Acts' : 'Hechos',
        chapter,
        verse: v,
        text: (version === 'WEB' ? 'web ' : 'rvr ') + v,
        version,
      })),
);

jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(() => Promise.resolve()),
  getAvailableVoicesAsync: jest.fn(() => Promise.resolve([])),
}));
jest.mock('expo-router', () => {
  const R = require('react');
  const router = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  return {
    useLocalSearchParams: () => mockState.params,
    useRouter: () => router,
    useFocusEffect: (cb: () => void) => R.useEffect(() => cb(), [cb]),
    Stack: {Screen: () => null},
  };
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('react-native-gesture-handler', () => {
  const chain: object = new Proxy({}, {get: () => () => chain});
  return {
    Gesture: {Pan: () => chain, Tap: () => chain},
    GestureDetector: ({children}: {children: unknown}) => children,
  };
});
jest.mock('@hooks/useTheme', () => {
  const value = {
    colors: new Proxy({}, {get: () => '#888888'}),
    isDark: false,
    mode: 'light',
    gradient: undefined,
  };
  return {useTheme: () => value};
});
jest.mock('@hooks/useBibleVersion', () => {
  let cached: {
    selectedVersion: unknown;
    setVersion: jest.Mock;
    availableVersions: unknown[];
  } | null = null;
  const get = () => {
    if (!cached || cached.selectedVersion !== mockState.version) {
      cached = {
        selectedVersion: mockState.version,
        setVersion: jest.fn(),
        availableVersions: [],
      };
    }
    return cached;
  };
  return {useBibleVersion: get, useBibleVersionOptional: get};
});
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@hooks/useContextualHint', () => {
  const value = {visible: false, dismiss: jest.fn()};
  return {useContextualHint: () => value};
});
jest.mock('@hooks/useBackHandlerStep', () => ({useBackHandlerStep: () => {}}));
jest.mock('@context/ToastContext', () => {
  const value = {
    success: jest.fn(),
    info: jest.fn(),
    warning: jest.fn(),
    error: jest.fn(),
  };
  return {useToast: () => value, ToastHost: () => null};
});
jest.mock('@context/ServicesContext', () => {
  const value = {
    achievementService: null,
    highlightService: null,
    notifyAchievements: jest.fn(),
  };
  return {useServices: () => value};
});
jest.mock('@context/FavoritesContext', () => {
  const value = {
    favorites: [],
    addFavorite: jest.fn(),
    removeFavorite: jest.fn(),
  };
  return {useFavorites: () => value};
});
jest.mock('@context/ReadingPlanProgressContext', () => {
  const value = {
    markChapterRead: jest.fn(async () => []),
    getPlanDuration: jest.fn(),
  };
  return {useReadingPlanProgress: () => value};
});
jest.mock('@context/ReadingProgressContext', () => {
  const value = {progress: {}, updateChapterProgress: jest.fn()};
  return {useReadingProgress: () => value};
});
jest.mock('@context/PremiumContext', () => {
  const value = {isPremium: true};
  return {usePremium: () => value, usePremiumOptional: () => value};
});
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => {}),
    getChapter: (b: number, c: number, v: string) => mockGetChapter(b, c, v),
    updateReadingProgress: jest.fn(async () => {}),
    getNoteForVerse: jest.fn(async () => null),
    getNotesForChapter: jest.fn(async () => []),
  },
}));
jest.mock('@lib/sync', () => ({getSyncEngine: () => null}));
jest.mock('@components/reading/ImmersiveReader', () => ({
  ImmersiveReader: () => null,
}));
jest.mock('@components/reading/CrossReferencesSheet', () => ({
  CrossReferencesSheet: () => null,
}));
jest.mock('@components/reading/OriginalLanguagesSheet', () => ({
  OriginalLanguagesSheet: () => null,
}));
jest.mock('@components/reading/ImageShareModal', () => ({
  ImageShareModal: () => null,
}));
jest.mock('@components/reading/NoteEditorModal', () => ({
  NoteEditorModal: () => null,
}));
jest.mock('@components/reading/ReaderPreferencesSheet', () => ({
  ...jest.requireActual('../src/components/reading/ReaderPreferencesSheet'),
  ReaderPreferencesSheet: () => null,
}));
jest.mock('@components/reading/AlsoInVersionsPanel', () => ({
  AlsoInVersionsPanel: () => null,
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));
jest.mock('@/features/collections/AddToCollectionSheet', () => ({
  AddToCollectionSheet: () => null,
}));

import {ReaderPreferencesProvider} from '../src/context/ReaderPreferencesContext';
import {
  AudioPlayerProvider,
  useAudioPlayer,
} from '../src/features/audio/context/AudioPlayerContext';
import {setLastPosition} from '../src/features/audio/lib/playbackPositionStore';
import {translations} from '../src/i18n/translations';
import VerseReadingScreen from '../app/(tabs)/verse/[book]/[chapter]';

const t = translations.es;
const mockSpeak = Speech.speak as jest.Mock;

// eslint-disable-next-line no-var
var engine: ReturnType<typeof useAudioPlayer> | null = null;
function EngineProbe() {
  engine = useAudioPlayer();
  return null;
}

const tree = () => (
  <AudioPlayerProvider>
    <ReaderPreferencesProvider>
      <VerseReadingScreen />
    </ReaderPreferencesProvider>
    <EngineProbe />
  </AudioPlayerProvider>
);

async function settle(r: ReturnType<typeof render>) {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      r.rerender(tree());
      await new Promise(res => setTimeout(res, 0));
    });
  }
}

/** Let the delayed play() (100 ms) run, then deliver each utterance's onStart. */
async function letItSpeak() {
  await act(async () => {
    await new Promise(res => setTimeout(res, 150));
  });
  for (const c of mockSpeak.mock.calls) {
    act(() => c[1]?.onStart?.());
  }
  await act(async () => {
    await new Promise(res => setTimeout(res, 150));
  });
}

async function openOn(version: Version) {
  mockState.version = version;
  const r = render(tree());
  await settle(r);
  await waitFor(() =>
    expect(mockGetChapter).toHaveBeenCalledWith(44, 8, version.id),
  );
  await settle(r);
  return r;
}

async function switchTo(r: ReturnType<typeof render>, version: Version) {
  mockState.version = version;
  await settle(r);
  await waitFor(() =>
    expect(mockGetChapter).toHaveBeenCalledWith(44, 8, version.id),
  );
  await settle(r);
  await letItSpeak();
}

/** The verse number the engine is on now. */
const engineVerse = () =>
  engine!.verses[engine!.state.currentVerseIndex]?.verse;

/** «Escuchar» in the reader, then move the voice to `verse` (as the scrubber does). */
async function listenAndSeek(r: ReturnType<typeof render>, verse: number) {
  fireEvent.press(r.getByText(t.verse.audio));
  await letItSpeak();
  const idx = engine!.verses.findIndex(v => v.verse === verse);
  act(() => engine!.goToVerse(idx));
  await letItSpeak();
  expect(engineVerse()).toBe(verse);
  expect(engine!.state.isPlaying).toBe(true);
}

beforeEach(async () => {
  // The provider persists the position (premium is on): no test may resume
  // from the one before.
  await AsyncStorage.clear();
  mockState = {version: RVR, params: {book: 'Hechos', chapter: '8'}};
  mockGetChapter.mockClear();
  mockSpeak.mockClear();
  engine = null;
});

describe('R9-746 — version re-sync keeps the verse number', () => {
  it('RVR1960 8:38 → WEB (no 8:37) stays on 8:38, not 8:39', async () => {
    const r = await openOn(RVR);
    await listenAndSeek(r, 38);
    expect(engine!.state.currentVerseIndex).toBe(37);

    await switchTo(r, WEB);
    expect(engine!.state.contentVersionId).toBe('WEB');
    expect(engineVerse()).toBe(38);
    expect(engine!.state.isPlaying).toBe(true);
    r.unmount();
  });

  it('WEB 8:38 → RVR1960 stays on 8:38, does not repeat 8:37', async () => {
    const r = await openOn(WEB);
    await listenAndSeek(r, 38);
    expect(engine!.state.currentVerseIndex).toBe(36);

    await switchTo(r, RVR);
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    expect(engineVerse()).toBe(38);
    r.unmount();
  });

  // A number the new version lacks resumes on the NEXT verse there: 8:37 was
  // not heard yet in WEB, and 8:38 neither skips nor repeats. Green with or
  // without the fix (the old index lands there too); it pins the decision.
  it('control: RVR1960 8:37 → WEB, which lacks it, goes on with 8:38', async () => {
    const r = await openOn(RVR);
    await listenAndSeek(r, 37);

    await switchTo(r, WEB);
    expect(engine!.state.contentVersionId).toBe('WEB');
    expect(engineVerse()).toBe(38);
    r.unmount();
  });
});

// «Continuar escuchando» (premium): the position saved in one version, resumed
// with another on screen. Reached e.g. from the Home card after switching
// version elsewhere; the saved blob carries the verse number (`verse`).
describe('R9-746 — premium resume keeps the verse number', () => {
  const toastInfo = () =>
    require('@context/ToastContext').useToast().info as jest.Mock;

  async function savedAt(verseIndex: number, verse: number, book: string) {
    await setLastPosition({
      book,
      chapter: 8,
      verseIndex,
      verse,
      totalVerses: book === 'Acts' ? 39 : 40,
      updatedAt: Date.now(),
    });
  }

  it('saved on RVR1960 8:38, resumed in WEB: 8:38, and the toast says so', async () => {
    await savedAt(37, 38, 'Hechos');
    const r = await openOn(WEB);
    toastInfo().mockClear();
    fireEvent.press(r.getByText(t.verse.audio));
    await letItSpeak();

    expect(engine!.state.contentVersionId).toBe('WEB');
    expect(engineVerse()).toBe(38);
    // The header names the book in the version's language (WEB → "Acts").
    expect(toastInfo()).toHaveBeenCalledWith(
      t.audio.resume.toast.replace('{{ref}}', 'Acts 8:38'),
    );
    r.unmount();
  });

  it('saved on WEB 8:38, resumed in RVR1960: 8:38, not 8:37', async () => {
    await savedAt(36, 38, 'Acts');
    const r = await openOn(RVR);
    fireEvent.press(r.getByText(t.verse.audio));
    await letItSpeak();

    expect(engine!.state.contentVersionId).toBe('RVR1960');
    expect(engineVerse()).toBe(38);
    r.unmount();
  });
});
