/**
 * R9-799 — the immersive follows the voice of a LIST over its chapter.
 *
 * S201 emulator: with Favoritos [Juan 3:16, Juan 3:17, Romanos 8:28]
 * playing, the immersive opened on Juan 3:16 stayed there while 3:17
 * sounded. The immersive follows the engine only when it is «bound»
 * (`isSameAudioChapter`: same book, chapter and LENGTH); a list of 3 over
 * the 36 rows of Juan 3 never is, so the follow effect never ran. Now the
 * spoken verse is followed by its number when it is in this chapter (as the
 * reader's `audioReaderRowIndex` marks it), and a verse elsewhere leaves the
 * one on screen.
 *
 * Lo REAL: the reader screen (the «Inmersivo» button, `resolveImmersiveOpen`
 * and its Modal), ImmersiveReader and AudioPlayerProvider (`loadChapter`
 * with `mode: 'playlist'`, `play`, the onDone → next verse chain). Lo
 * sustituido: expo-speech (the test delivers onStart and onDone), the
 * SQLite layer, premium (on), the reader's sheets and the contexts this
 * behaviour does not read. Scaffold: `readerAudioPlaylistImmersiveOpen`.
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

// Fake clock: the waits below advance it instead of sleeping on the real one.
// After advancing, ONE real macrotask is yielded (`setImmediate` is not faked)
// so the promise chains drain as they did under the real timers. Only
// `setTimeout`/`setInterval` and `Date` are faked. A real `setTimeout(r, 0)`
// lasts 1 ms nominally in Node: a 0 advances 1.
const avanzaReloj = async (ms: number) => {
  await jest.advanceTimersByTimeAsync(Math.max(1, ms));
  await new Promise<void>(res => setImmediate(res));
};
beforeEach(() => {
  jest.useFakeTimers({
    doNotFake: [
      'setImmediate',
      'clearImmediate',
      'nextTick',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'performance',
      'hrtime',
    ],
  });
});
afterEach(() => {
  jest.useRealTimers();
});

async function settle(r: Screen) {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      r.rerender(tree());
      await avanzaReloj(0);
    });
  }
}
const wait = (ms: number) =>
  act(async () => {
    await avanzaReloj(ms);
  });
const lastCall = () => mockSpeak.mock.calls[mockSpeak.mock.calls.length - 1];

const juan = (verse: number) => ({
  book: 'Juan',
  chapter: 3,
  verse,
  text: `rvr ${verse}`,
});
const rom = {book: 'Romanos', chapter: 8, verse: 28, text: 'rvr 8:28'};

/** The reference the engine voices now («Juan 3:17»). */
const engineRef = () => {
  const v = engine!.verses[engine!.state.currentVerseIndex];
  return v ? `${v.book} ${v.chapter}:${v.verse}` : null;
};

/** The immersive's progress, «17 / 36» (null: the immersive is closed). */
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
  await settle(r);
  await waitFor(() =>
    expect(mockGetChapter).toHaveBeenCalledWith(43, 3, 'RVR1960'),
  );
  await settle(r);
  return r;
}

/** Queue `queue` (a list, or the chapter), voice its verse `at`, and start it. */
async function playQueue(
  r: Screen,
  queue: {book: string; chapter: number; verse: number; text: string}[],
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
  await wait(50);
  act(() => lastCall()[1].onStart());
  await settle(r);
  expect(engine!.queueInfo.mode).toBe(mode);
  expect(engine!.state.isPlaying).toBe(true);
}

/** The verse sounding ends; the engine voices the next one (50 ms) and it starts. */
async function nextVerseSounds(r: Screen) {
  act(() => lastCall()[1].onDone());
  await wait(80);
  act(() => lastCall()[1].onStart());
  await settle(r);
}

async function openImmersive(r: Screen) {
  fireEvent.press(r.getAllByText(t.verse.immersive)[0]);
  await settle(r);
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockState = {version: RVR, params: {book: 'Juan', chapter: '3'}};
  mockMissing = null;
  mockGetChapter.mockClear();
  mockSpeak.mockClear();
  engine = null;
});

describe('R9-799 — the immersive follows a list over its chapter', () => {
  it('[Juan 3:16, Juan 3:17, Romanos 8:28]: 16/36, then 17/36 with 3:17; Romanos leaves 17/36', async () => {
    const r = await openJuan3();
    await playQueue(r, [juan(16), juan(17), rom], 0, 'playlist');
    await openImmersive(r);
    expect(immersiveAt(r)).toBe('16 / 36');

    await nextVerseSounds(r);
    expect(engineRef()).toBe('Juan 3:17');
    expect(immersiveAt(r)).toBe('17 / 36');

    // Romanos 8:28 is not in Juan 3: the verse on screen stays.
    await nextVerseSounds(r);
    expect(engineRef()).toBe('Romanos 8:28');
    expect(immersiveAt(r)).toBe('17 / 36');
    r.unmount();
  });

  it('by NUMBER, not by list index: a reader without 3:20 follows [3:19, 3:21] onto 3:21', async () => {
    mockMissing = 20;
    const r = await openJuan3();
    await playQueue(r, [juan(19), juan(21)], 0, 'playlist');
    await openImmersive(r);
    expect(immersiveAt(r)).toBe('19 / 35');

    await nextVerseSounds(r);
    expect(engineRef()).toBe('Juan 3:21');
    // Row 20 of 35 is 3:21 here (3:20 missing); index 1 would be 3:2.
    expect(immersiveAt(r)).toBe('20 / 35');
    r.unmount();
  });

  // Control, the same before and after: the chapter queue is bound and
  // follows by its index.
  it('control: the chapter queue on 3:16 → 3:17 follows (16/36 → 17/36)', async () => {
    const r = await openJuan3();
    await playQueue(
      r,
      Array.from({length: 36}, (_, i) => juan(i + 1)),
      15,
      'chapter',
    );
    await openImmersive(r);
    // Bound (and premium): the scrubber's caption takes the progress's place.
    const caption = (n: number) =>
      t.audio.scrub.preview
        .replace('{{n}}', String(n))
        .replace('{{total}}', '36');
    expect(r.getByText(caption(16))).toBeTruthy();
    await nextVerseSounds(r);
    expect(r.getByText(caption(17))).toBeTruthy();
    r.unmount();
  });
});

// revA (S202) #1: «Auto» (the immersive's reading timer, 3 s minimum a
// verse) drives the verse while it is on, as before R9-799.
describe('R9-799 — «Auto» on: the list does not pull the immersive back', () => {
  const autoOn = (r: Screen) =>
    fireEvent.press(r.getByLabelText(t.verse.autoPlay));
  /**
   * The controls hide after 3 s: a tap on the screen brings them back (the
   * full-screen tap layer). «Auto» on reads «Pausar»; the immersive's is the
   * last one drawn.
   */
  const autoOff = async (r: Screen) => {
    if (!r.queryByLabelText(t.verse.closeImmersive)) {
      const tapLayer = r.UNSAFE_root.findAll(
        n =>
          n.props.activeOpacity === 1 && typeof n.props.onPress === 'function',
      )[0];
      fireEvent.press(tapLayer);
      await settle(r);
    }
    const buttons = r.getAllByLabelText(t.verse.pause);
    fireEvent.press(buttons[buttons.length - 1]);
  };
  /**
   * Wait for «Auto» to bring the counter to `target` (one step is 3 s plus
   * the 300 ms transition; under load it runs late, so no fixed wait).
   */
  const autoReaches = async (r: Screen, target: string) => {
    const deadline = Date.now() + 10000;
    while (immersiveAt(r) !== target && Date.now() < deadline) {
      await wait(50);
      await settle(r);
    }
    expect(immersiveAt(r)).toBe(target);
  };

  it('revA Q2: «Auto» reaches 18/36; 3:17 sounding leaves it on 18/36 (not back to 17)', async () => {
    const r = await openJuan3();
    await playQueue(r, [juan(16), juan(17), rom], 0, 'playlist');
    await openImmersive(r);
    expect(immersiveAt(r)).toBe('16 / 36');
    autoOn(r);
    await autoReaches(r, '17 / 36');
    await autoReaches(r, '18 / 36');

    await nextVerseSounds(r);
    expect(engineRef()).toBe('Juan 3:17');
    expect(immersiveAt(r)).toBe('18 / 36');
    r.unmount();
  }, 30000);

  // Measured: turning «Auto» off leaves the verse where «Auto» left it (no
  // jump back to the one sounding); the NEXT spoken verse of the list moves
  // it, as the follow did before «Auto».
  it('«Auto» off: no jump back at once; the next verse of the list moves it', async () => {
    const r = await openJuan3();
    await playQueue(r, [juan(16), juan(20)], 0, 'playlist');
    await openImmersive(r);
    autoOn(r);
    await autoReaches(r, '17 / 36');

    await autoOff(r);
    await settle(r);
    expect(r.getByLabelText(t.verse.autoPlay)).toBeTruthy();
    expect(engineRef()).toBe('Juan 3:16');
    expect(immersiveAt(r)).toBe('17 / 36');

    await nextVerseSounds(r);
    expect(engineRef()).toBe('Juan 3:20');
    expect(immersiveAt(r)).toBe('20 / 36');
    r.unmount();
  }, 30000);
});

// revA (S202) #4, #5 and #2: what the list follow must NOT take, and what
// it does after a gesture (decided).
describe('R9-799 — the edges of the list follow', () => {
  // revA M1: comparing the chapter alone (no book) kept the suite green.
  it('revA Q1: the same chapter and verse in ANOTHER book ([Jn 3:17, Ro 3:16]) stays on 17/36', async () => {
    const r = await openJuan3();
    const rom316 = {book: 'Romanos', chapter: 3, verse: 16, text: 'rvr ro'};
    await playQueue(r, [juan(17), rom316], 0, 'playlist');
    await openImmersive(r);
    expect(immersiveAt(r)).toBe('17 / 36');

    await nextVerseSounds(r);
    expect(engineRef()).toBe('Romanos 3:16');
    expect(immersiveAt(r)).toBe('17 / 36');
    r.unmount();
  });

  // revA M3: without the `mode !== 'playlist'` guard, a CHAPTER queue that
  // is not bound (here: 36 verses over a reader of 35, without 3:20; live,
  // a version with another verse count before the re-sync lands) would be
  // followed by number. A chapter queue is followed only when bound, by
  // index (the control above); unbound, the immersive stays.
  it('revA M3: an unbound CHAPTER queue is not followed by number (stays 23/35)', async () => {
    mockMissing = 20;
    const r = await openJuan3();
    await playQueue(
      r,
      Array.from({length: 36}, (_, i) => juan(i + 1)),
      22,
      'chapter',
    );
    await openImmersive(r);
    expect(immersiveAt(r)).toBe('23 / 35');

    await nextVerseSounds(r);
    await nextVerseSounds(r);
    expect(engineRef()).toBe('Juan 3:25');
    expect(immersiveAt(r)).toBe('23 / 35');
    r.unmount();
  });

  // revA #2 (Q3), DECIDED by the orchestrator (S202): with a list, the
  // immersive's «Siguiente» moves the screen only (the voice is not bound),
  // and the next spoken verse of this chapter brings it back — what the
  // reader already does with a list (its auto-scroll to the spoken row).
  // Pinned so that a change here is made knowingly.
  it('decided (revA Q3): «Siguiente» twice (18/36), then 3:17 sounds → back to 17/36', async () => {
    const r = await openJuan3();
    await playQueue(r, [juan(16), juan(17), rom], 0, 'playlist');
    await openImmersive(r);
    fireEvent.press(r.getAllByLabelText(t.verse.nextVerse)[0]);
    await wait(400);
    fireEvent.press(r.getAllByLabelText(t.verse.nextVerse)[0]);
    await wait(400);
    await settle(r);
    expect(immersiveAt(r)).toBe('18 / 36');
    expect(engineRef()).toBe('Juan 3:16');

    await nextVerseSounds(r);
    expect(engineRef()).toBe('Juan 3:17');
    expect(immersiveAt(r)).toBe('17 / 36');
    r.unmount();
  });
});
