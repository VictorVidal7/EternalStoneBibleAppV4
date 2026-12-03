/**
 * R9-805 — the immersive's listen/pause control does what the reader's does
 * in the same state.
 *
 * Piece 1 (R9-798 in the immersive): while a verse is being STARTED (speak
 * sent, onStart not back: ~1-2 s on a slow TTS engine) the mini player and
 * the reader's buttons say «Pausar» and a tap pauses; the immersive's own
 * play/pause read `isPlaying` alone, said «Reproducir audio» and a tap spoke
 * the same verse again.
 *
 * Lo REAL: the reader screen (its header rendered, its «Inmersivo» button
 * and Modal), ImmersiveReader and AudioPlayerProvider. Lo sustituido:
 * expo-speech (the test delivers onStart), the SQLite layer, premium (a
 * flag), the reader's sheets and the contexts this behaviour does not read.
 * Scaffold: `immersiveReaderListFollowR9799`. FAKE timers throughout (the
 * immersive's 100 ms deferred play and its 3 s timers run only when the test
 * moves the clock): no wait races a real timer.
 */
import {act, fireEvent, render} from '@testing-library/react-native';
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
var mockPremium = {isPremium: true, isLoading: false};

// Juan 3: 36 verses ("rvr N", the text the queues below carry too).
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
    usePathname: () => '/verse',
    useFocusEffect: (cb: () => void) => R.useEffect(() => cb(), [cb]),
    // The header is rendered: its play/pause button is the reader's other one.
    Stack: {
      Screen: ({options}: {options?: {headerRight?: () => unknown}}) =>
        options?.headerRight?.() ?? null,
    },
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
    Gesture: new Proxy({}, {get: () => () => chain}),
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
    show: jest.fn(),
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
    isFavorite: () => false,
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
// Premium is a flag the cases set BEFORE rendering (never flipped live).
jest.mock('@context/PremiumContext', () => ({
  usePremium: () => mockPremium,
  usePremiumOptional: () => mockPremium,
}));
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
type Screen = ReturnType<typeof render>;

/**
 * Move the FAKE clock `ms` (0: no timer runs), then let the promises and
 * the renders land. Nothing here waits on a real timer.
 */
async function settle(r: Screen, ms = 0) {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      r.rerender(tree());
      if (i === 0 && ms > 0) jest.advanceTimersByTime(ms);
      for (let k = 0; k < 10; k++) await Promise.resolve();
    });
  }
}
/** The immersive's deferred play (`setTimeout(play, 100)`), and its speak. */
const runDeferredPlay = (r: Screen) => settle(r, 150);

const lastCall = () => mockSpeak.mock.calls[mockSpeak.mock.calls.length - 1];
const spoken = () => mockSpeak.mock.calls.map(c => String(c[0]));

const juan = (verse: number) => ({
  book: 'Juan',
  chapter: 3,
  verse,
  text: `rvr ${verse}`,
});
const JUAN_3 = Array.from({length: 36}, (_, i) => juan(i + 1));

/** The reference the engine holds now («Juan 3:16»). */
const engineRef = () => {
  const v = engine!.verses[engine!.state.currentVerseIndex];
  return v ? `${v.book} ${v.chapter}:${v.verse}` : null;
};

async function openJuan3() {
  const r = render(tree());
  for (let i = 0; i < 10 && mockGetChapter.mock.calls.length === 0; i++) {
    await settle(r);
  }
  expect(mockGetChapter).toHaveBeenCalledWith(43, 3, 'RVR1960');
  await settle(r);
  return r;
}

async function openImmersive(r: Screen) {
  fireEvent.press(r.getAllByText(t.verse.immersive)[0]);
  await settle(r);
  expect(r.getByLabelText(t.verse.closeImmersive)).toBeTruthy();
}

type Phase = 'sounding' | 'starting' | 'paused';
type Queue = {book: string; chapter: number; verse: number; text: string}[];

/**
 * Load `queue` (a list, or the chapter), go to its verse `at` and play it up
 * to `phase`: «starting» withholds the onStart (`isLoading`, not playing).
 */
async function queueIn(
  r: Screen,
  phase: Phase,
  queue: Queue,
  at: number,
  mode: 'playlist' | 'chapter',
) {
  act(() =>
    engine!.loadChapter(
      queue,
      mode === 'playlist' ? {mode, label: 'Favoritos'} : undefined,
    ),
  );
  act(() => engine!.goToVerse(at));
  act(() => {
    engine!.play();
  });
  await settle(r);
  expect(spoken()).toEqual([queue[at].text]);
  expect(engine!.state.isLoading).toBe(true);
  expect(engine!.state.isPlaying).toBe(false);
  if (phase !== 'starting') {
    act(() => lastCall()[1].onStart());
    await settle(r);
    expect(engine!.state.isPlaying).toBe(true);
    expect(engine!.state.isLoading).toBe(false);
  }
  if (phase === 'paused') {
    await act(async () => {
      await engine!.pause();
    });
    await settle(r);
    expect(engine!.state.isPaused).toBe(true);
  }
  expect(engine!.queueInfo.mode).toBe(mode);
}

const count = (r: Screen, label: string) => r.queryAllByLabelText(label).length;
/**
 * The immersive's pause control, by its label: «Pausar audio» or
 * «Reproducir audio» (the mini player, which shares them, is not mounted).
 */
const immersivePlayPause = (r: Screen) =>
  count(r, t.audio.a11y.pause)
    ? 'pause'
    : count(r, t.audio.a11y.play)
      ? 'play'
      : 'none';
/** Press it, whatever it says. */
const pressImmersivePlayPause = (r: Screen) =>
  fireEvent.press(
    r.queryAllByLabelText(t.audio.a11y.pause)[0] ??
      r.getByLabelText(t.audio.a11y.play),
  );
/** What the reader's toolbar and header buttons say: «Pausar» or «Audio». */
const readerToolbar = (r: Screen) =>
  r.queryAllByText(t.verse.pause).length
    ? 'pause'
    : r.queryAllByText(t.verse.audio).length
      ? 'listen'
      : 'none';
const readerHeader = (r: Screen) =>
  count(r, t.verse.pause)
    ? 'pause'
    : count(r, t.verse.audio)
      ? 'listen'
      : 'none';

beforeEach(async () => {
  jest.useFakeTimers();
  await AsyncStorage.clear();
  mockState = {version: RVR, params: {book: 'Juan', chapter: '3'}};
  mockPremium = {isPremium: true, isLoading: false};
  mockGetChapter.mockClear();
  mockSpeak.mockClear();
  engine = null;
});
afterEach(() => {
  jest.useRealTimers();
});

describe('R9-805 — the immersive play/pause while a verse is being started', () => {
  it('bound and starting: «Pausar audio» and «Escuchando», as the reader says «Pausar»', async () => {
    const r = await openJuan3();
    await queueIn(r, 'starting', JUAN_3, 15, 'chapter');
    await openImmersive(r);

    expect(readerToolbar(r)).toBe('pause');
    expect(readerHeader(r)).toBe('pause');
    expect(immersivePlayPause(r)).toBe('pause');
    expect(r.queryAllByText(t.audio.immersive.listening)).toHaveLength(1);
    expect(r.queryAllByText(t.audio.immersive.paused)).toHaveLength(0);
    r.unmount();
  });

  it('a tap while it starts pauses: the verse is not spoken again', async () => {
    const r = await openJuan3();
    await queueIn(r, 'starting', JUAN_3, 15, 'chapter');
    await openImmersive(r);

    pressImmersivePlayPause(r);
    await settle(r);
    await runDeferredPlay(r);

    expect(spoken()).toEqual(['rvr 16']);
    expect(engine!.state.isPaused).toBe(true);
    expect(engine!.state.isLoading).toBe(false);
    expect(immersivePlayPause(r)).toBe('play');
    expect(r.queryAllByText(t.audio.immersive.paused)).toHaveLength(1);
    r.unmount();
  });

  it('through the immersive’s own «Escuchar»: once its deferred play speaks, «Pausar audio», and a tap pauses', async () => {
    const r = await openJuan3();
    await openImmersive(r);
    fireEvent.press(r.getByLabelText(t.audio.immersive.listen));
    await settle(r);
    await runDeferredPlay(r);
    expect(spoken()).toEqual(['rvr 1']);
    expect(engine!.state.isLoading).toBe(true);
    expect(engine!.state.isPlaying).toBe(false);

    expect(immersivePlayPause(r)).toBe('pause');
    pressImmersivePlayPause(r);
    await settle(r);
    await runDeferredPlay(r);

    expect(spoken()).toEqual(['rvr 1']);
    expect(engine!.state.isPaused).toBe(true);
    r.unmount();
  });

  // Controls, the same before and after.
  it('control: sounding, «Pausar audio» pauses; then «Reproducir audio» speaks the verse again', async () => {
    const r = await openJuan3();
    await queueIn(r, 'sounding', JUAN_3, 15, 'chapter');
    await openImmersive(r);
    expect(immersivePlayPause(r)).toBe('pause');

    fireEvent.press(r.getByLabelText(t.audio.a11y.pause));
    await settle(r);
    expect(engine!.state.isPaused).toBe(true);
    expect(immersivePlayPause(r)).toBe('play');
    expect(spoken()).toEqual(['rvr 16']);

    fireEvent.press(r.getByLabelText(t.audio.a11y.play));
    await settle(r);
    await runDeferredPlay(r);
    expect(spoken()).toEqual(['rvr 16', 'rvr 16']);
    expect(engineRef()).toBe('Juan 3:16');
    expect(engine!.queueInfo.mode).toBe('chapter');
    r.unmount();
  });
});
