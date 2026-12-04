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
 * Piece 2 (a list sounding): with a list (Favoritos [Juan 3:16, Juan 3:17,
 * Romanos 8:28]) sounding or starting, the reader's header and toolbar say
 * «Pausar» and a tap pauses the list (measured, S204: the «reader» cases
 * below). The immersive, never bound to a list, offered «Escuchar», and its
 * tap replaced the list with the chapter (queue `chapter`, 36, Juan 3:16).
 * Now it says «Pausar audio» and pauses the list. With the list PAUSED both
 * load the chapter (the reader's «Audio», the immersive's «Escuchar»):
 * pinned as decided, unchanged.
 *
 * S205 (same control, same scaffold): R9-817, the immersive's deferred play
 * after «Escuchar» does not speak a verse twice (its own describe below).
 * R9-818, another chapter starting when the immersive opens: it follows it
 * and binds; unbound, any queue sounding gets the pause (two cases mount
 * ImmersiveReader alone, `directMount`). R9-819, a free user gets only the
 * pause while something sounds (the two R9-805 free cases flipped with it).
 * R9-821, «Auto» and a second button side by side fit a 411 dp row (styles
 * and the width budget; the layout itself is the emulator's).
 *
 * Lo REAL: the reader screen (its header rendered, its «Inmersivo» button
 * and Modal), ImmersiveReader and AudioPlayerProvider. Lo sustituido:
 * expo-speech (the test delivers onStart), the SQLite layer, premium (a
 * flag), the reader's sheets and the contexts this behaviour does not read.
 * Scaffold: `immersiveReaderListFollowR9799`. FAKE timers throughout (the
 * immersive's 100 ms deferred play and its 3 s timers run only when the test
 * moves the clock): no wait races a real timer.
 */
import type {ReactElement} from 'react';
import {act, fireEvent, render} from '@testing-library/react-native';
import {StyleSheet} from 'react-native';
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
import {ImmersiveReader} from '../src/components/reading/ImmersiveReader';
import VerseReadingScreen from '../app/(tabs)/verse/[book]/[chapter]';

const t = translations.es;
const mockSpeak = Speech.speak as jest.Mock;

// eslint-disable-next-line no-var
var engine: ReturnType<typeof useAudioPlayer> | null = null;
function EngineProbe() {
  engine = useAudioPlayer();
  return null;
}

// R9-818 (its direct cases): when set, the tree mounts this in place of the
// reader screen, under the same providers (null: the engine alone).
let directMount: (() => ReactElement | null) | null = null;

const tree = () => (
  <AudioPlayerProvider>
    <ReaderPreferencesProvider>
      {directMount ? directMount() : <VerseReadingScreen />}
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

/** The immersive's static progress, «16 / 36» (null: closed, or bound). */
const immersiveAt = (r: Screen) => {
  const progress = r.UNSAFE_root.findAll(
    x =>
      String(x.type) === 'Text' &&
      Array.isArray(x.props.children) &&
      x.props.children[1] === ' / ',
  );
  return progress.length > 0 ? progress[0].props.children.join('') : null;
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
  directMount = null;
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

// R9-817 — «Escuchar» plays 100 ms later (so loadChapter's refs settle). In
// that window the immersive is already bound and says «Reproducir audio»: a
// tap ran startListening again and the verse was spoken twice (dI, S204:
// «rvr 1» twice). As the reader's `deferPlay` (R9-798 W1): one deferred play,
// dropped when the engine was touched in the window. The clock moves only
// when the test says (fake timers), so the order is forced, not raced: the
// tap lands 50 ms in, and the two deferred plays run 50 ms apart, each with
// its speak delivered before the next (two plays run in the same tick
// collapse into one speak through the engine's run guard, R9-426).
/** Run the deferred plays one at a time: 60 ms, then 60 ms more. */
const runDeferredPlaysApart = async (r: Screen) => {
  await settle(r, 60);
  await settle(r, 60);
};

describe('R9-817 — the immersive’s deferred play does not speak a verse twice', () => {
  it('«Escuchar», then a tap on «Reproducir audio» 50 ms in: the verse is spoken once', async () => {
    const r = await openJuan3();
    await openImmersive(r);
    fireEvent.press(r.getByLabelText(t.audio.immersive.listen));
    await settle(r, 50);
    // The window: loaded and bound, nothing spoken yet.
    expect(spoken()).toEqual([]);
    expect(immersivePlayPause(r)).toBe('play');

    fireEvent.press(r.getByLabelText(t.audio.a11y.play));
    await runDeferredPlaysApart(r);

    expect(spoken()).toEqual(['rvr 1']);
    expect(engineRef()).toBe('Juan 3:1');
    expect(immersivePlayPause(r)).toBe('pause');
    r.unmount();
  });

  it('the reader’s own deferred play still to come (auto-immersive on listen): a tap in the immersive in that window, one speak', async () => {
    await AsyncStorage.setItem(
      '@reader_preferences',
      JSON.stringify({autoImmersiveOnListen: true}),
    );
    const r = await openJuan3();
    fireEvent.press(r.getByText(t.verse.audio));
    // Its play is deferred after an await (the saved position): let it be
    // scheduled first, then 50 ms in.
    await settle(r);
    await settle(r, 50);
    // The immersive opened by itself, bound to the chapter the reader loaded.
    expect(r.getByLabelText(t.verse.closeImmersive)).toBeTruthy();
    expect(spoken()).toEqual([]);
    expect(immersivePlayPause(r)).toBe('play');

    fireEvent.press(r.getByLabelText(t.audio.a11y.play));
    await runDeferredPlaysApart(r);

    expect(spoken()).toEqual(['rvr 1']);
    expect(immersivePlayPause(r)).toBe('pause');
    r.unmount();
  });

  it('control: «Escuchar», sounding, «Pausar audio», then «Reproducir audio» resumes (a pause there when deferred is the one resumed)', async () => {
    const r = await openJuan3();
    await openImmersive(r);
    fireEvent.press(r.getByLabelText(t.audio.immersive.listen));
    await settle(r);
    await runDeferredPlay(r);
    act(() => lastCall()[1].onStart());
    await settle(r);
    expect(engine!.state.isPlaying).toBe(true);

    fireEvent.press(r.getByLabelText(t.audio.a11y.pause));
    await settle(r);
    expect(engine!.state.isPaused).toBe(true);
    fireEvent.press(r.getByLabelText(t.audio.a11y.play));
    await settle(r);
    await runDeferredPlay(r);

    expect(spoken()).toEqual(['rvr 1', 'rvr 1']);
    expect(engine!.state.isLoading).toBe(true);
    r.unmount();
  });

  // The reader's other two guard cases (readerAudioDeferredPlayR9798), here:
  // the engine touched in the window from outside the immersive.
  it('another queue loaded in the window (a list): the deferred play does not start it', async () => {
    const r = await openJuan3();
    await openImmersive(r);
    fireEvent.press(r.getByLabelText(t.audio.immersive.listen));
    await settle(r, 50);
    act(() =>
      engine!.loadChapter([juan(16), juan(17)], {
        mode: 'playlist',
        label: 'Favoritos',
      }),
    );
    await settle(r);
    await runDeferredPlaysApart(r);

    expect(spoken()).toEqual([]);
    expect(engine!.queueInfo.mode).toBe('playlist');
    expect(engine!.state.isPlaying).toBe(false);
    expect(engine!.state.isLoading).toBe(false);
    r.unmount();
  });

  it('play then pause in the window: the deferred play does not wake the pause', async () => {
    const r = await openJuan3();
    await openImmersive(r);
    fireEvent.press(r.getByLabelText(t.audio.immersive.listen));
    await settle(r, 50);
    act(() => {
      engine!.play();
    });
    await settle(r);
    expect(spoken()).toEqual(['rvr 1']);
    await act(async () => {
      await engine!.pause();
    });
    await settle(r);
    expect(engine!.state.isPaused).toBe(true);
    await runDeferredPlaysApart(r);

    expect(spoken()).toEqual(['rvr 1']);
    expect(engine!.state.isPaused).toBe(true);
    r.unmount();
  });

  it('closed inside the window after two taps (as the reader at unmount): no timer left, nothing is spoken', async () => {
    const r = await openJuan3();
    await openImmersive(r);
    fireEvent.press(r.getByLabelText(t.audio.immersive.listen));
    await settle(r, 50);
    fireEvent.press(r.getByLabelText(t.audio.a11y.play));
    await settle(r);
    fireEvent.press(r.getByLabelText(t.verse.closeImmersive));
    await settle(r);
    expect(r.queryByLabelText(t.verse.closeImmersive)).toBeNull();
    await runDeferredPlaysApart(r);

    expect(spoken()).toEqual([]);
    r.unmount();
  });
});

const rom = {book: 'Romanos', chapter: 8, verse: 28, text: 'rvr 8:28'};
const LIST = [juan(16), juan(17), rom];

/** The immersive's listen control with a list: «Pausar audio» or «Escuchar». */
const pressListControl = (r: Screen) =>
  fireEvent.press(
    r.queryAllByLabelText(t.audio.a11y.pause)[0] ??
      r.getByLabelText(t.audio.immersive.listen),
  );
/** The list is still the queue, on `ref`, and nothing new was spoken. */
const expectListIntact = (ref: string, text: string) => {
  expect(engine!.queueInfo.mode).toBe('playlist');
  expect(engine!.verses).toHaveLength(3);
  expect(engineRef()).toBe(ref);
  expect(spoken()).toEqual([text]);
};

describe('R9-805 — a list sounding: the immersive pauses it, as the reader does', () => {
  for (const phase of ['sounding', 'starting'] as const) {
    it(`the list ${phase}: «Pausar audio» / «Escuchando» in place of «Escuchar»; «Auto» stays; not bound`, async () => {
      const r = await openJuan3();
      await queueIn(r, phase, LIST, 0, 'playlist');
      await openImmersive(r);

      // The reader, behind the immersive, in this same state.
      expect(readerToolbar(r)).toBe('pause');
      expect(readerHeader(r)).toBe('pause');

      expect(count(r, t.audio.immersive.listen)).toBe(0);
      expect(immersivePlayPause(r)).toBe('pause');
      expect(r.queryAllByText(t.audio.immersive.listening)).toHaveLength(1);
      // «Auto» (decided in S202, 8def1a8d) is untouched: there, and enabled.
      const auto = r.getByLabelText(t.verse.autoPlay);
      expect(auto.props.accessibilityState).toEqual({disabled: false});
      // Not bound: the static progress, no scrubber.
      expect(r.queryByLabelText(t.audio.scrub.a11yLabel)).toBeNull();
      expect(immersiveAt(r)).toBe('16 / 36');
      r.unmount();
    });

    it(`the list ${phase}: a tap pauses the LIST (not replaced by the chapter); then «Escuchar» is back`, async () => {
      const r = await openJuan3();
      await queueIn(r, phase, LIST, 0, 'playlist');
      await openImmersive(r);

      pressListControl(r);
      await settle(r);
      await runDeferredPlay(r);

      expectListIntact('Juan 3:16', 'rvr 16');
      expect(engine!.state.isPaused).toBe(true);
      expect(engine!.state.isPlaying).toBe(false);
      expect(engine!.state.isLoading).toBe(false);
      expect(immersivePlayPause(r)).toBe('none');
      expect(count(r, t.audio.immersive.listen)).toBe(1);
      expect(readerToolbar(r)).toBe('listen');
      r.unmount();
    });
  }

  // The reader does not look at which chapter the sounding verse is in:
  // neither does the immersive (a list is never replaced while it sounds).
  it('the list sounding a verse of ANOTHER chapter (Romanos 8:28): «Pausar audio» too, and a tap pauses it', async () => {
    const r = await openJuan3();
    await queueIn(r, 'sounding', LIST, 2, 'playlist');
    await openImmersive(r);
    expect(readerToolbar(r)).toBe('pause');
    expect(count(r, t.audio.immersive.listen)).toBe(0);
    expect(immersivePlayPause(r)).toBe('pause');

    pressListControl(r);
    await settle(r);
    await runDeferredPlay(r);
    expectListIntact('Romanos 8:28', 'rvr 8:28');
    expect(engine!.state.isPaused).toBe(true);
    r.unmount();
  });

  // Between two verses (the onDone of one delivered, the engine's 50 ms
  // before it sends the next): the list still sounds for the control, so
  // «Escuchar» does not come back for a moment at every verse.
  it('between two verses of the list: still «Pausar audio»; a tap there pauses and the next verse is not spoken', async () => {
    const r = await openJuan3();
    await queueIn(r, 'sounding', LIST, 0, 'playlist');
    await openImmersive(r);

    act(() => lastCall()[1].onDone());
    await settle(r);
    expect(spoken()).toEqual(['rvr 16']);
    expect(count(r, t.audio.immersive.listen)).toBe(0);
    expect(immersivePlayPause(r)).toBe('pause');

    pressListControl(r);
    await settle(r);
    await runDeferredPlay(r);
    expectListIntact('Juan 3:16', 'rvr 16');
    expect(engine!.state.isPaused).toBe(true);
    r.unmount();
  });

  it('the next verse of the list being sent and sounding (3:17): «Pausar audio» throughout; the list ENDED: «Escuchar» again, as the reader says «Audio»', async () => {
    const r = await openJuan3();
    await queueIn(r, 'sounding', [juan(16), juan(17)], 0, 'playlist');
    await openImmersive(r);

    act(() => lastCall()[1].onDone());
    await settle(r, 60);
    expect(spoken()).toEqual(['rvr 16', 'rvr 17']);
    expect(count(r, t.audio.immersive.listen)).toBe(0);
    expect(immersivePlayPause(r)).toBe('pause');
    act(() => lastCall()[1].onStart());
    await settle(r);
    expect(engineRef()).toBe('Juan 3:17');
    expect(count(r, t.audio.immersive.listen)).toBe(0);
    expect(immersivePlayPause(r)).toBe('pause');

    // The last verse of the list ends: nothing sounds any more.
    act(() => lastCall()[1].onDone());
    await settle(r, 60);
    expect(spoken()).toEqual(['rvr 16', 'rvr 17']);
    expect(engine!.state.isPlaying).toBe(false);
    expect(readerToolbar(r)).toBe('listen');
    expect(immersivePlayPause(r)).toBe('none');
    expect(count(r, t.audio.immersive.listen)).toBe(1);
    r.unmount();
  });

  // DECIDED (S204, the orchestrator): the immersive does what the reader does
  // in the same state. With the list PAUSED the reader's «Audio» loads the
  // chapter (the case below), so the immersive's «Escuchar» loads it too,
  // from the verse on screen. Unchanged; pinned so a change is made knowingly.
  it('decided: the list PAUSED → «Escuchar», and its tap loads the chapter from the verse on screen', async () => {
    const r = await openJuan3();
    await queueIn(r, 'paused', LIST, 0, 'playlist');
    await openImmersive(r);
    expect(readerToolbar(r)).toBe('listen');
    expect(immersivePlayPause(r)).toBe('none');
    expect(count(r, t.audio.immersive.listen)).toBe(1);

    fireEvent.press(r.getByLabelText(t.audio.immersive.listen));
    await settle(r);
    await runDeferredPlay(r);
    expect(engine!.queueInfo.mode).toBe('chapter');
    expect(engine!.verses).toHaveLength(36);
    expect(engineRef()).toBe('Juan 3:16');
    expect(spoken()).toEqual(['rvr 16', 'rvr 16']);
    r.unmount();
  });

  // Free: no «Escuchar» in the immersive (it is premium's), as before. Since
  // R9-819 (S205, decided by delegation) a free user gets the PAUSE while
  // something sounds: this case said «no pause» until then. Its tap: the
  // R9-819 describe below.
  for (const phase of ['sounding', 'starting'] as const) {
    it(`free: the list ${phase} → «Auto», enabled, and the pause (R9-819); no «Escuchar»`, async () => {
      mockPremium = {isPremium: false, isLoading: false};
      const r = await openJuan3();
      await queueIn(r, phase, LIST, 0, 'playlist');
      await openImmersive(r);
      expect(count(r, t.audio.immersive.listen)).toBe(0);
      expect(immersivePlayPause(r)).toBe('pause');
      const auto = r.getByLabelText(t.verse.autoPlay);
      expect(auto.props.accessibilityState).toEqual({disabled: false});
      expectListIntact('Juan 3:16', 'rvr 16');
      r.unmount();
    });
  }
});

// The reference (measured in S204, dI-sonda): what the READER's own buttons
// do with a list, the immersive closed. Controls: if the reader changes
// here, the immersive's cases above are the ones to revisit.
describe('R9-805 — the reference: the reader’s buttons with a list', () => {
  const pressToolbar = (r: Screen) =>
    fireEvent.press(
      r.queryAllByText(t.verse.pause)[0] ?? r.getByText(t.verse.audio),
    );
  const pressHeader = (r: Screen) =>
    fireEvent.press(
      r.queryAllByLabelText(t.verse.pause)[0] ??
        r.getByLabelText(t.verse.audio),
    );

  it('the list sounding: «Pausar» on both; the toolbar pauses the list', async () => {
    const r = await openJuan3();
    await queueIn(r, 'sounding', LIST, 0, 'playlist');
    expect(readerToolbar(r)).toBe('pause');
    expect(readerHeader(r)).toBe('pause');
    pressToolbar(r);
    await settle(r);
    await runDeferredPlay(r);
    expectListIntact('Juan 3:16', 'rvr 16');
    expect(engine!.state.isPaused).toBe(true);
    r.unmount();
  });

  it('the list starting: «Pausar» on both; the header button pauses the list', async () => {
    const r = await openJuan3();
    await queueIn(r, 'starting', LIST, 0, 'playlist');
    expect(readerToolbar(r)).toBe('pause');
    expect(readerHeader(r)).toBe('pause');
    pressHeader(r);
    await settle(r);
    await runDeferredPlay(r);
    expectListIntact('Juan 3:16', 'rvr 16');
    expect(engine!.state.isPaused).toBe(true);
    r.unmount();
  });

  it('the list paused: «Audio» on both; a tap loads the chapter (36, from Juan 3:1)', async () => {
    const r = await openJuan3();
    await queueIn(r, 'paused', LIST, 0, 'playlist');
    expect(readerToolbar(r)).toBe('listen');
    expect(readerHeader(r)).toBe('listen');
    pressToolbar(r);
    await settle(r);
    await runDeferredPlay(r);
    expect(engine!.queueInfo.mode).toBe('chapter');
    expect(engine!.verses).toHaveLength(36);
    expect(engineRef()).toBe('Juan 3:1');
    expect(spoken()).toEqual(['rvr 16', 'rvr 1']);
    r.unmount();
  });
});

// R9-818 — a chapter queue of ANOTHER chapter (Juan 2) being started when
// the immersive opens from Juan 3: the reader says «Pausar». The immersive
// opened on Juan 3, unbound, and offered «Escuchar» (its tap replaced the
// queue with Juan 3), because the opening read `isPlaying` alone (revI,
// S204). Opened with Juan 2 already sounding it followed it and bound: now
// starting is the same. And whatever the queue, unbound and sounding or
// starting, the immersive offers the pause, not «Escuchar».
const juan2 = (verse: number) => ({
  book: 'Juan',
  chapter: 2,
  verse,
  text: `j2 ${verse}`,
});
const JUAN_2 = Array.from({length: 25}, (_, i) => juan2(i + 1));
const scrubber = (r: Screen) => r.queryByLabelText(t.audio.scrub.a11yLabel);

describe('R9-818 — another chapter starting when the immersive opens', () => {
  for (const phase of ['starting', 'sounding'] as const) {
    it(`Juan 2 ${phase}, opened from Juan 3: the immersive follows it to Juan 2:2 and binds; «Pausar audio», no «Escuchar»; a tap pauses Juan 2`, async () => {
      const r = await openJuan3();
      await queueIn(r, phase, JUAN_2, 1, 'chapter');
      await openImmersive(r);

      expect(readerToolbar(r)).toBe('pause');
      // On Juan 2:2, bound: the scrubber, not the static «N / 36».
      expect(r.getAllByText('Juan 2:2').length).toBeGreaterThan(0);
      expect(scrubber(r)).not.toBeNull();
      expect(immersiveAt(r)).toBeNull();
      expect(count(r, t.audio.immersive.listen)).toBe(0);
      expect(immersivePlayPause(r)).toBe('pause');

      if (phase === 'starting') {
        // Its onStart lands: still bound, still the pause.
        act(() => lastCall()[1].onStart());
        await settle(r);
        expect(scrubber(r)).not.toBeNull();
        expect(immersivePlayPause(r)).toBe('pause');
      }

      pressImmersivePlayPause(r);
      await settle(r);
      await runDeferredPlay(r);
      expect(engine!.state.isPaused).toBe(true);
      expect(engine!.queueInfo.mode).toBe('chapter');
      expect(engine!.verses).toHaveLength(25);
      expect(engineRef()).toBe('Juan 2:2');
      expect(spoken()).toEqual(['j2 2']);
      r.unmount();
    });
  }

  // The immersive's own condition, mounted alone with the real engine: Juan
  // 3 on screen, a chapter queue it does not bind to (Juan 2) sounding or
  // starting. The reader's «Pausar» does not look at the queue; neither
  // does the immersive any more (it required a list).
  const JUAN_3_ROWS = Array.from({length: 36}, (_, i) => ({
    id: i + 1,
    bookNumber: 43,
    book: 'Juan',
    chapter: 3,
    verse: i + 1,
    text: `rvr ${i + 1}`,
    version: 'RVR1960',
  }));
  const onClose = jest.fn();
  for (const phase of ['sounding', 'starting'] as const) {
    it(`mounted alone, Juan 2 ${phase} and Juan 3 on screen (unbound): «Pausar audio» in place of «Escuchar»; a tap pauses Juan 2, not replaced`, async () => {
      directMount = () => null;
      const r = render(tree());
      await settle(r);
      await queueIn(r, phase, JUAN_2, 1, 'chapter');
      directMount = () => (
        <ImmersiveReader verses={JUAN_3_ROWS} onClose={onClose} />
      );
      await settle(r);

      expect(r.getByLabelText(t.verse.closeImmersive)).toBeTruthy();
      expect(scrubber(r)).toBeNull();
      expect(immersiveAt(r)).toBe('1 / 36');
      expect(count(r, t.audio.immersive.listen)).toBe(0);
      expect(immersivePlayPause(r)).toBe('pause');

      pressImmersivePlayPause(r);
      await settle(r);
      await runDeferredPlay(r);
      expect(engine!.state.isPaused).toBe(true);
      expect(engine!.queueInfo.mode).toBe('chapter');
      expect(engine!.verses).toHaveLength(25);
      expect(engineRef()).toBe('Juan 2:2');
      expect(spoken()).toEqual(['j2 2']);
      // Paused: «Escuchar» again (it loads Juan 3), as with a list paused.
      expect(immersivePlayPause(r)).toBe('none');
      expect(count(r, t.audio.immersive.listen)).toBe(1);
      r.unmount();
    });
  }

  // The same, free (R9-819): the pause, and paused no control at all.
  for (const phase of ['sounding', 'starting'] as const) {
    it(`free, mounted alone, Juan 2 ${phase} and Juan 3 on screen (unbound): the pause; its tap only pauses; then no audio control`, async () => {
      mockPremium = {isPremium: false, isLoading: false};
      directMount = () => null;
      const r = render(tree());
      await settle(r);
      await queueIn(r, phase, JUAN_2, 1, 'chapter');
      directMount = () => (
        <ImmersiveReader verses={JUAN_3_ROWS} onClose={onClose} />
      );
      await settle(r);
      expect(count(r, t.audio.immersive.listen)).toBe(0);
      expect(immersivePlayPause(r)).toBe('pause');

      pressImmersivePlayPause(r);
      await settle(r);
      await runDeferredPlay(r);
      expect(engine!.state.isPaused).toBe(true);
      expect(engine!.verses).toHaveLength(25);
      expect(engineRef()).toBe('Juan 2:2');
      expect(spoken()).toEqual(['j2 2']);
      expect(immersivePlayPause(r)).toBe('none');
      expect(count(r, t.audio.immersive.listen)).toBe(0);
      r.unmount();
    });
  }
});

// R9-819 — DECIDED by delegation (2026-12-03, CONTINUAR.md §8): a FREE user
// sees a PAUSE in the immersive while something sounds or starts (a list or
// a chapter, bound or not); the immersive suppresses the mini player, whose
// pause is free, so there was no way to quiet the voice without closing (dI,
// S204: only «Avance automático»). The tap only pauses: nothing is played,
// loaded or sought (no speak after the clock passes the 100 ms, the queue
// and the verse unchanged). Nothing else opens: no «Escuchar», no resume
// («Reproducir audio»), no scrubber; paused, no audio control at all.
// «Avance automático» (`autoScrollDeadForFree`) is untouched.
describe('R9-819 — a free user gets only the pause in the immersive', () => {
  const free = () => {
    mockPremium = {isPremium: false, isLoading: false};
  };
  /** After the tap: paused, and nothing played, loaded or sought. */
  const expectOnlyPaused = (
    mode: 'playlist' | 'chapter',
    n: number,
    ref: string,
    text: string,
  ) => {
    expect(engine!.state.isPaused).toBe(true);
    expect(engine!.state.isPlaying).toBe(false);
    expect(engine!.state.isLoading).toBe(false);
    expect(engine!.queueInfo.mode).toBe(mode);
    expect(engine!.verses).toHaveLength(n);
    expect(engineRef()).toBe(ref);
    expect(spoken()).toEqual([text]);
  };
  /** No audio control of any kind: no pause, no play, no «Escuchar». */
  const expectNoAudioControl = (r: Screen) => {
    expect(immersivePlayPause(r)).toBe('none');
    expect(count(r, t.audio.immersive.listen)).toBe(0);
    expect(r.queryAllByText(t.audio.immersive.listening)).toHaveLength(0);
    expect(r.queryAllByText(t.audio.immersive.paused)).toHaveLength(0);
    expect(scrubber(r)).toBeNull();
  };

  for (const phase of ['sounding', 'starting'] as const) {
    it(`free, a list ${phase}: «Pausar audio» / «Escuchando»; its tap only pauses the list; then no audio control`, async () => {
      free();
      const r = await openJuan3();
      await queueIn(r, phase, LIST, 0, 'playlist');
      await openImmersive(r);
      expect(immersivePlayPause(r)).toBe('pause');
      expect(r.queryAllByText(t.audio.immersive.listening)).toHaveLength(1);
      expect(count(r, t.audio.immersive.listen)).toBe(0);
      expect(scrubber(r)).toBeNull();

      pressImmersivePlayPause(r);
      await settle(r);
      await runDeferredPlay(r);
      expectOnlyPaused('playlist', 3, 'Juan 3:16', 'rvr 16');
      expectNoAudioControl(r);
      // «Auto» there, enabled (nothing bound).
      const auto = r.getByLabelText(t.verse.autoPlay);
      expect(auto.props.accessibilityState).toEqual({disabled: false});
      r.unmount();
    });

    it(`free, this chapter bound and ${phase}: the pause, no scrubber; «Auto» as before; its tap only pauses; then no audio control`, async () => {
      free();
      const r = await openJuan3();
      await queueIn(r, phase, JUAN_3, 15, 'chapter');
      await openImmersive(r);
      expect(immersivePlayPause(r)).toBe('pause');
      expect(count(r, t.audio.immersive.listen)).toBe(0);
      expect(scrubber(r)).toBeNull();
      expect(immersiveAt(r)).toBe('16 / 36');
      // `autoScrollDeadForFree` unchanged: disabled while it sounds bound.
      const auto = r.getByLabelText(t.verse.autoPlay);
      expect(auto.props.accessibilityState).toEqual({
        disabled: phase === 'sounding',
      });

      pressImmersivePlayPause(r);
      await settle(r);
      await runDeferredPlay(r);
      expectOnlyPaused('chapter', 36, 'Juan 3:16', 'rvr 16');
      expectNoAudioControl(r);
      r.unmount();
    });
  }

  it('free, another chapter starting (Juan 2) opened from Juan 3: follows it (R9-818), the pause, its tap only pauses', async () => {
    free();
    const r = await openJuan3();
    await queueIn(r, 'starting', JUAN_2, 1, 'chapter');
    await openImmersive(r);
    expect(r.getAllByText('Juan 2:2').length).toBeGreaterThan(0);
    expect(immersivePlayPause(r)).toBe('pause');
    expect(scrubber(r)).toBeNull();

    pressImmersivePlayPause(r);
    await settle(r);
    await runDeferredPlay(r);
    expectOnlyPaused('chapter', 25, 'Juan 2:2', 'j2 2');
    expectNoAudioControl(r);
    r.unmount();
  });

  for (const mode of ['playlist', 'chapter'] as const) {
    it(`free, ${mode === 'playlist' ? 'a list' : 'this chapter'} PAUSED: no audio control (no «Escuchar», no resume), as before`, async () => {
      free();
      const r = await openJuan3();
      await queueIn(
        r,
        'paused',
        mode === 'playlist' ? LIST : JUAN_3,
        mode === 'playlist' ? 0 : 15,
        mode,
      );
      await openImmersive(r);
      expectNoAudioControl(r);
      r.unmount();
    });
  }

  it('control, premium unchanged: this chapter bound and sounding → its play/pause and the scrubber', async () => {
    const r = await openJuan3();
    await queueIn(r, 'sounding', JUAN_3, 15, 'chapter');
    await openImmersive(r);
    expect(immersivePlayPause(r)).toBe('pause');
    expect(scrubber(r)).not.toBeNull();
    r.unmount();
  });
});

// R9-821 — measured on the emulator (S205, emu1, Medium_Phone 1080 px =
// 411 dp, es): «Avance automático» and the pause («Escuchando») side by
// side in the row form took ~350 dp; between the two 56 dp nav buttons and
// the row's 20 dp sides only 259 dp are left. The pause was cut to
// «Escuchand» and the next-verse button (›) pushed off screen. jest does not
// lay out: this pins what it can read, the styles and props of the pair,
// and checks the width budget they give with the label widths measured on
// the emulator (es: «Avance automático» 121 dp, its widest word 71,
// «Escuchando» 82; «Escuchar» and en at the same ~7.2 dp per character).
// The real check is the emulator's: the orchestrator repeats it.
type Flat = {
  flexDirection?: string;
  flexShrink?: number;
  paddingHorizontal?: number;
  marginHorizontal?: number;
  gap?: number;
  borderRadius?: number;
};
const flat = (el: {props: {style?: unknown}}) =>
  (StyleSheet.flatten(el.props.style as never) ?? {}) as Flat;
/** The row between the nav buttons on a 411 dp phone. */
const ROW_BETWEEN_NAV = 411 - 2 * 20 - 2 * 56;
const ICON = 24;
const LABEL_DP: Record<string, {whole: number; widestWord: number}> = {
  'Avance automático': {whole: 121, widestWord: 71},
  Escuchando: {whole: 82, widestWord: 82},
  Escuchar: {whole: 58, widestWord: 58},
  'Auto-scroll': {whole: 79, widestWord: 79},
  Listening: {whole: 65, widestWord: 65},
  Listen: {whole: 43, widestWord: 43},
};
/** The narrowest a button can be with its style and label. */
const minWidth = (s: Flat, label: string, lines: number | undefined) => {
  const pad = 2 * (s.paddingHorizontal ?? 0);
  const text =
    s.flexShrink && (lines ?? 0) >= 2
      ? LABEL_DP[label].widestWord
      : LABEL_DP[label].whole;
  return s.flexDirection === 'column'
    ? pad + Math.max(ICON, text)
    : pad + ICON + (s.gap ?? 0) + text;
};

describe('R9-821 — «Auto» and a second button side by side fit a 411 dp row', () => {
  /**
   * The pair's container: the nearest ancestor laid out as a row with a gap
   * that is not a button (the buttons are rounded; the composite above a
   * button's host view carries the button's own style).
   */
  const pairContainer = (el: {parent: unknown}) => {
    let node = el.parent as {
      props: {style?: unknown};
      parent: unknown;
    } | null;
    while (node) {
      const s = flat(node);
      if (s.flexDirection === 'row' && s.gap != null && s.borderRadius == null)
        return s;
      node = node.parent as typeof node;
    }
    throw new Error('no pair container');
  };
  const expectFits = (
    r: Screen,
    second: {a11y: string; text: string; en: string},
  ) => {
    const auto = r.getByLabelText(t.verse.autoPlay);
    const other = r.getByLabelText(second.a11y);
    const autoText = r.getByText(t.verse.autoPlay);
    const otherText = r.getByText(second.text);
    const box = pairContainer(auto);
    const autoS = flat(auto);
    const otherS = flat(other);
    for (const [autoLabel, otherLabel] of [
      [t.verse.autoPlay, second.text],
      [translations.en.verse.autoPlay, second.en],
    ]) {
      const need =
        minWidth(autoS, autoLabel, autoText.props.numberOfLines) +
        (box.gap ?? 0) +
        minWidth(otherS, otherLabel, otherText.props.numberOfLines) +
        2 * (box.marginHorizontal ?? 0);
      expect({autoLabel, need, fits: need <= ROW_BETWEEN_NAV}).toEqual({
        autoLabel,
        need,
        fits: true,
      });
    }
    // The pair shrinks inside the row instead of pushing the › out.
    expect(box.flexShrink).toBe(1);
    // «Auto» may shrink and wrap; the other keeps its one word whole.
    expect(autoS.flexShrink).toBe(1);
    expect(autoText.props.numberOfLines).toBe(2);
    expect(otherS.flexShrink ?? 0).toBe(0);
    expect(otherText.props.numberOfLines).toBe(1);
  };

  it('premium, a list sounding: «Auto» and the pause («Escuchando») fit', async () => {
    const r = await openJuan3();
    await queueIn(r, 'sounding', LIST, 0, 'playlist');
    await openImmersive(r);
    expectFits(r, {
      a11y: t.audio.a11y.pause,
      text: t.audio.immersive.listening,
      en: translations.en.audio.immersive.listening,
    });
    r.unmount();
  });

  it('free, a chapter bound and starting: «Auto» and the pause fit', async () => {
    mockPremium = {isPremium: false, isLoading: false};
    const r = await openJuan3();
    await queueIn(r, 'starting', JUAN_3, 15, 'chapter');
    await openImmersive(r);
    expectFits(r, {
      a11y: t.audio.a11y.pause,
      text: t.audio.immersive.listening,
      en: translations.en.audio.immersive.listening,
    });
    r.unmount();
  });

  it('premium, nothing sounding: «Auto» and «Escuchar» fit (the same row)', async () => {
    const r = await openJuan3();
    await openImmersive(r);
    expectFits(r, {
      a11y: t.audio.immersive.listen,
      text: t.audio.immersive.listen,
      en: translations.en.audio.immersive.listen,
    });
    r.unmount();
  });

  // Decided (S205, measured by emu3, premium, Juan 3, nothing sounding):
  // the default «Escuchar» keeps the pair's form, icon over text, as the
  // pause that takes its place; the row fits (~62 dp tall).
  it('premium, nothing sounding (the default): «Escuchar» carries the pair’s styles and props', async () => {
    const r = await openJuan3();
    await openImmersive(r);
    const listen = flat(r.getByLabelText(t.audio.immersive.listen));
    expect(listen.flexDirection).toBe('column');
    expect(listen.paddingHorizontal).toBe(12);
    expect(listen.flexShrink ?? 0).toBe(0);
    const text = r.getByText(t.audio.immersive.listen);
    expect(text.props.numberOfLines).toBe(1);
    expect(StyleSheet.flatten(text.props.style).textAlign).toBe('center');
    // And «Auto» beside it is the pair's «Auto».
    const autoS = flat(r.getByLabelText(t.verse.autoPlay));
    expect(autoS.flexDirection).toBe('column');
    expect(autoS.flexShrink).toBe(1);
    expect(r.getByText(t.verse.autoPlay).props.numberOfLines).toBe(2);
    r.unmount();
  });

  it('control: free, nothing sounding: «Auto» alone keeps its row form', async () => {
    mockPremium = {isPremium: false, isLoading: false};
    const r = await openJuan3();
    await openImmersive(r);
    const autoS = flat(r.getByLabelText(t.verse.autoPlay));
    expect(autoS.flexDirection).toBe('row');
    expect(autoS.paddingHorizontal).toBe(20);
    expect(autoS.flexShrink).toBeUndefined();
    expect(r.getByText(t.verse.autoPlay).props.numberOfLines).toBeUndefined();
    r.unmount();
  });
});

// S206 (R9-821 with large text) — measured on the emulator (emu1,
// Medium_Phone 1080 px = 411 dp, font_scale 1.3, es, free, Juan 3 sounding):
// «Avance automático» read «Avance / automát…». «Escuchando» kept its whole
// width (274 px = 104 dp; 82 dp at 1.0) and left «Auto» 83 dp of text for
// «automático», which at 1.3 asks ~92. A third line would split the word.
// Round 1 (adjustsFontSizeToFit) failed on the emulator (emu6): Android
// split the word («Avance a / utomático»), the split text fit 2 lines and
// nothing shrank; at 1.0 the label shrank to ONE line (~0.84), unlike S205.
// The fix: with the pair, «Auto»'s label stops growing with the system
// scale at 1.1 (maxFontSizeMultiplier): ≤ 78 dp for «automático», in 83.
// At 1.0 nothing changes. The same width model as above, the labels at 1.3
// capped by their maxFontSizeMultiplier. The real check is the emulator's.
const FONT_SCALE = 1.3;
type LabelProps = {
  numberOfLines?: number;
  adjustsFontSizeToFit?: boolean;
  maxFontSizeMultiplier?: number;
};
/** The narrowest a button can be at FONT_SCALE with its style and label. */
const minWidthAt13 = (s: Flat, label: string, text: LabelProps) => {
  const scale = Math.min(FONT_SCALE, text.maxFontSizeMultiplier || FONT_SCALE);
  const words =
    s.flexShrink && (text.numberOfLines ?? 0) >= 2
      ? LABEL_DP[label].widestWord
      : LABEL_DP[label].whole;
  const w = words * scale;
  const pad = 2 * (s.paddingHorizontal ?? 0);
  return s.flexDirection === 'column'
    ? pad + Math.max(ICON, w)
    : pad + ICON + (s.gap ?? 0) + w;
};

describe('R9-821 at font scale 1.3 — no label of the pair is cut', () => {
  const pairBox = (el: {parent: unknown}) => {
    let node = el.parent as {props: {style?: unknown}; parent: unknown} | null;
    while (node) {
      const s = flat(node);
      if (s.flexDirection === 'row' && s.gap != null && s.borderRadius == null)
        return s;
      node = node.parent as typeof node;
    }
    throw new Error('no pair container');
  };
  const expectFitsAt13 = (
    r: Screen,
    second: {a11y: string; text: string; en: string},
  ) => {
    const auto = r.getByLabelText(t.verse.autoPlay);
    const autoText = r.getByText(t.verse.autoPlay).props as LabelProps;
    const otherText = r.getByText(second.text).props as LabelProps;
    const box = pairBox(auto);
    const autoS = flat(auto);
    const otherS = flat(r.getByLabelText(second.a11y));
    for (const [autoLabel, otherLabel] of [
      [t.verse.autoPlay, second.text],
      [translations.en.verse.autoPlay, second.en],
    ]) {
      const need = Math.round(
        minWidthAt13(autoS, autoLabel, autoText) +
          (box.gap ?? 0) +
          minWidthAt13(otherS, otherLabel, otherText) +
          2 * (box.marginHorizontal ?? 0),
      );
      expect({autoLabel, need, fits: need <= ROW_BETWEEN_NAV}).toEqual({
        autoLabel,
        need,
        fits: true,
      });
    }
    // «Auto»'s label: two lines, growth capped at 1.1, its font never
    // adjusted (that changed 1.0). The other keeps the full system scale.
    expect({
      lines: autoText.numberOfLines,
      max: autoText.maxFontSizeMultiplier,
      fit: autoText.adjustsFontSizeToFit,
    }).toEqual({lines: 2, max: 1.1, fit: undefined});
    expect(otherText.maxFontSizeMultiplier).toBeUndefined();
    expect(otherText.adjustsFontSizeToFit).toBeUndefined();
  };

  it('free, a chapter bound and starting (the measured case): «Auto» and «Escuchando» fit', async () => {
    mockPremium = {isPremium: false, isLoading: false};
    const r = await openJuan3();
    await queueIn(r, 'starting', JUAN_3, 15, 'chapter');
    await openImmersive(r);
    expectFitsAt13(r, {
      a11y: t.audio.a11y.pause,
      text: t.audio.immersive.listening,
      en: translations.en.audio.immersive.listening,
    });
    r.unmount();
  });

  it('premium, a list sounding: «Auto» and «Escuchando» fit', async () => {
    const r = await openJuan3();
    await queueIn(r, 'sounding', LIST, 0, 'playlist');
    await openImmersive(r);
    expectFitsAt13(r, {
      a11y: t.audio.a11y.pause,
      text: t.audio.immersive.listening,
      en: translations.en.audio.immersive.listening,
    });
    r.unmount();
  });

  it('premium, nothing sounding: «Auto» and «Escuchar» fit', async () => {
    const r = await openJuan3();
    await openImmersive(r);
    expectFitsAt13(r, {
      a11y: t.audio.immersive.listen,
      text: t.audio.immersive.listen,
      en: translations.en.audio.immersive.listen,
    });
    r.unmount();
  });

  it('control: free, nothing sounding: «Auto» alone keeps the full system scale', async () => {
    mockPremium = {isPremium: false, isLoading: false};
    const r = await openJuan3();
    await openImmersive(r);
    const text = r.getByText(t.verse.autoPlay).props as LabelProps;
    expect(text.maxFontSizeMultiplier).toBeUndefined();
    expect(text.adjustsFontSizeToFit).toBeUndefined();
    r.unmount();
  });
});
