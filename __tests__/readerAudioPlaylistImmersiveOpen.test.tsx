/**
 * revL3 #1/#2 (S200) — with a LIST playing, the immersive opens on the row
 * the reader marks as spoken (`audioReaderRowIndex`), or at the top when the
 * reader marks none.
 *
 * `resolveImmersiveOpen` seeded the reader's chapter with the ENGINE index
 * whenever the engine's first verse was in this chapter. A list is not this
 * chapter's rows: with [Juan 3:16, Romanos 8:28] it opened on Juan 3:1 while
 * 3:16 sounded (index 0) and on Juan 3:2 while Romanos 8:28 sounded (index
 * 1); a plan day of Juan 3 whole (with 3:20) in a reader without 3:20,
 * sounding 3:25 (index 24), opened on 3:26.
 *
 * Lo REAL: the reader screen («Inmersivo» button, `audioReaderRowIndex`,
 * `resolveImmersiveOpen`) and AudioPlayerProvider (`loadChapter` with
 * `mode: 'playlist'`, `goToVerse`, `play`). Lo sustituido: expo-speech, the
 * SQLite layer, premium (on), ImmersiveReader (records the verse it opens
 * on), the reader's sheets and the contexts this behaviour does not read.
 * Scaffold: revL3's probe (`readerAudioPlaylistSpokenRow`).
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

// eslint-disable-next-line no-var
var mockState: {version: Version; params: {book: string; chapter: string}} = {
  version: RVR,
  params: {book: 'Juan', chapter: '3'},
};

// eslint-disable-next-line no-var
var mockMissing: number | null = null;
// eslint-disable-next-line no-var
var mockImmersive: {
  verses: {verse: number; book: string}[];
  startIndex: number;
} | null = null;
// Juan 3: 36 verses ("rvr N", the text the lists below carry too).
const mockGetChapter = jest.fn(
  async (bookId: number, chapter: number, version: string) =>
    Array.from({length: 36}, (_, i) => ({
      id: i + 1,
      bookNumber: bookId,
      book: 'Juan',
      chapter,
      verse: i + 1,
      text: `rvr ${i + 1}`,
      version,
    })).filter(v => v.verse !== mockMissing),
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
  ImmersiveReader: (p: {
    verses: {verse: number; book: string}[];
    startIndex: number;
  }) => {
    mockImmersive = {verses: p.verses, startIndex: p.startIndex};
    return null;
  },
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

/** Open the reader of Juan 3 (bookId 43) in `version`. */
async function openOn(version: Version) {
  mockState.version = version;
  const r = render(tree());
  await settle(r);
  await waitFor(() =>
    expect(mockGetChapter).toHaveBeenCalledWith(43, 3, version.id),
  );
  await settle(r);
  return r;
}

/** The reference the engine is on now («Juan 3:16»). */
const engineRef = () => {
  const v = engine!.verses[engine!.state.currentVerseIndex];
  return v ? `${v.book} ${v.chapter}:${v.verse}` : null;
};

beforeEach(async () => {
  await AsyncStorage.clear();
  mockState = {version: RVR, params: {book: 'Juan', chapter: '3'}};
  mockGetChapter.mockClear();
  mockSpeak.mockClear();
  engine = null;
});

const juan = (verse: number) => ({
  book: 'Juan',
  chapter: 3,
  verse,
  text: `rvr ${verse}`,
});

/** Queue `list` as a playlist, voice its verse `at`, and let it speak. */
async function playList(
  r: ReturnType<typeof render>,
  list: {book: string; chapter: number; verse: number; text: string}[],
  at: number,
) {
  act(() => engine!.loadChapter(list, {mode: 'playlist', label: 'Mi lista'}));
  act(() => engine!.goToVerse(at));
  act(() => {
    engine!.play();
  });
  await letItSpeak();
  await settle(r);
  expect(engine!.queueInfo.mode).toBe('playlist');
  expect(engine!.state.isPlaying).toBe(true);
}

const rom = {book: 'Romanos', chapter: 8, verse: 28, text: 'rvr 8:28'};

async function openImmersive(r: ReturnType<typeof render>) {
  mockImmersive = null;
  fireEvent.press(r.getAllByText(t.verse.immersive)[0]);
  await settle(r);
  const v = mockImmersive!.verses[mockImmersive!.startIndex];
  return `${v.book} ${(v as unknown as {chapter: number}).chapter}:${v.verse}`;
}

describe('revL3 #1/#2 — the immersive opens on the spoken row', () => {
  afterEach(() => {
    mockMissing = null;
  });

  it('[Juan 3:16, Romanos 8:28] on Juan 3:16: opens on Juan 3:16, not 3:1', async () => {
    const r = await openOn(RVR);
    await playList(r, [juan(16), rom], 0);
    expect(engineRef()).toBe('Juan 3:16');
    expect(await openImmersive(r)).toBe('Juan 3:16');
    expect(mockImmersive!.verses).toHaveLength(36);
    r.unmount();
  });

  it('[Juan 3:16, Romanos 8:28] on Romanos 8:28: opens at the top, not on 3:2', async () => {
    const r = await openOn(RVR);
    await playList(r, [juan(16), rom], 1);
    expect(engineRef()).toBe('Romanos 8:28');
    expect(await openImmersive(r)).toBe('Juan 3:1');
    expect(mockImmersive!.startIndex).toBe(0);
    r.unmount();
  });

  it('plan day of Juan 3 whole, reader without 3:20, on 3:25: opens on 3:25, not 3:26', async () => {
    mockMissing = 20;
    const r = await openOn(RVR);
    await playList(
      r,
      Array.from({length: 36}, (_, i) => juan(i + 1)),
      24,
    );
    expect(engineRef()).toBe('Juan 3:25');
    expect(await openImmersive(r)).toBe('Juan 3:25');
    r.unmount();
  });

  // Controls, green before and after. A list whose FIRST verse is elsewhere
  // ([Romanos 8:28, Juan 3:16]) is "narrating elsewhere": the immersive opens
  // the engine's own list on the verse it speaks (unchanged). A chapter
  // queue opens on the engine index, as always.
  it('control: [Romanos 8:28, Juan 3:16] on Juan 3:16 opens the list on Juan 3:16', async () => {
    const r = await openOn(RVR);
    await playList(r, [rom, juan(16)], 1);
    expect(engineRef()).toBe('Juan 3:16');
    expect(await openImmersive(r)).toBe('Juan 3:16');
    expect(mockImmersive!.verses).toHaveLength(2);
    r.unmount();
  });

  it('control: the chapter queue on 3:16 opens on 3:16', async () => {
    const r = await openOn(RVR);
    act(() =>
      engine!.loadChapter(Array.from({length: 36}, (_, i) => juan(i + 1))),
    );
    act(() => engine!.goToVerse(15));
    act(() => {
      engine!.play();
    });
    await letItSpeak();
    await settle(r);
    expect(engine!.queueInfo.mode).toBe('chapter');
    expect(await openImmersive(r)).toBe('Juan 3:16');
    r.unmount();
  });
});
