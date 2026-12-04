/**
 * L3 (S200) — with a LIST playing, the reader marks the row of the verse the
 * engine SPEAKS, if it is in this chapter, and no row if it is not.
 *
 * The reader read "the engine voices this chapter" off the engine's FIRST
 * verse and then lit the row at the engine's INDEX. With [Juan 3:16,
 * Romanos 8:28] playing the second, the reader of Juan 3 lit Juan 3:2 (list
 * index 1 taken as a chapter index) and underlined its karaoke word while
 * Romanos 8:28 sounded; playing the first, it lit Juan 3:1, not 3:16.
 *
 * Lo REAL: the reader screen (the "being read" row, KaraokeText) and
 * AudioPlayerProvider (`loadChapter` with `mode: 'playlist'`, `goToVerse`,
 * `play`, the word boundaries). Lo sustituido: expo-speech, the SQLite layer,
 * premium (on), the reader's sheets and the contexts this behaviour does not
 * read. Scaffold: `readerAudioVersionPlaylistR9771`.
 */
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import * as Speech from 'expo-speech';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {ScrollView, StyleSheet, TouchableOpacity} from 'react-native';
import {staticColors} from '../src/styles/designTokens';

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

// Juan 3: 36 verses ("rvr N", the text the lists below carry too), without
// `mockMissing` if set (a version that omits a verse, as WEB omits Hch 8:37).
// eslint-disable-next-line no-var
var mockMissing: number | null = null;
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

async function settle(r: ReturnType<typeof render>) {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      r.rerender(tree());
      await avanzaReloj(0);
    });
  }
}

/** Let the delayed play() (100 ms) run, then deliver each utterance's onStart. */
async function letItSpeak() {
  await act(async () => {
    await avanzaReloj(150);
  });
  for (const c of mockSpeak.mock.calls) {
    act(() => c[1]?.onStart?.());
  }
  await act(async () => {
    await avanzaReloj(150);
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
  mockMissing = null;
  mockGetChapter.mockClear();
  mockSpeak.mockClear();
  engine = null;
});

type Row = ReturnType<ReturnType<typeof render>['UNSAFE_getAllByType']>[0];

/** The verse rows of the reader (host nodes carrying the per-verse a11y hint). */
function rows(r: ReturnType<typeof render>): {n: number; node: Row}[] {
  const [pre, post] = t.verse.verseA11yLabel.split('{{n}}');
  return r.UNSAFE_root.findAll(
    n =>
      typeof n.type === 'string' &&
      n.props.accessibilityHint === t.verse.verseA11yHint,
  ).map(node => {
    const label: string = node.props.accessibilityLabel;
    const n = Number(label.slice(pre.length, label.indexOf(post.slice(0, 1))));
    return {n, node};
  });
}

/** Verse numbers of the rows painted "being read" (the gold row tint). */
const readRows = (r: ReturnType<typeof render>) =>
  rows(r)
    .filter(
      ({node}) =>
        StyleSheet.flatten(node.props.style)?.backgroundColor ===
        staticColors.goldTint08,
    )
    .map(({n}) => n);

/** Verse numbers of the rows with an underlined (karaoke) word. */
const karaokeRows = (r: ReturnType<typeof render>) =>
  rows(r)
    .filter(
      ({node}) =>
        node.findAll(
          c =>
            typeof c.type === 'string' &&
            StyleSheet.flatten(c.props.style)?.textDecorationLine ===
              'underline',
        ).length > 0,
    )
    .map(({n}) => n);

/** Deliver a word boundary (the first word) for the utterance now speaking. */
function speakFirstWord() {
  const last = mockSpeak.mock.calls[mockSpeak.mock.calls.length - 1];
  act(() => last[1]?.onBoundary?.({charIndex: 0, charLength: 3}));
}

/**
 * Verse numbers of the rows the Focus spotlight leaves lit (others dimmed),
 * read off the row's own style (the host's opacity is TouchableOpacity's).
 */
const litRows = (r: ReturnType<typeof render>) => {
  const [pre] = t.verse.verseA11yLabel.split('{{n}}');
  const all = r
    .UNSAFE_getAllByType(TouchableOpacity)
    .filter(node => node.props.accessibilityHint === t.verse.verseA11yHint)
    .map(node => ({
      n: parseInt(String(node.props.accessibilityLabel).slice(pre.length), 10),
      opacity: StyleSheet.flatten(node.props.style)?.opacity,
    }));
  return all.some(x => x.opacity !== 1)
    ? all.filter(x => x.opacity === 1).map(x => x.n)
    : 'all';
};

const scrollTo = (ScrollView as unknown as {prototype: {scrollTo: jest.Mock}})
  .prototype.scrollTo;

/** Each row reports its top: verse n at n * 100. */
function layOutRows(r: ReturnType<typeof render>) {
  for (const {n, node} of rows(r)) {
    fireEvent(node, 'layout', {
      nativeEvent: {layout: {x: 0, y: n * 100, width: 400, height: 80}},
    });
  }
}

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

describe('L3 — with a list playing, the reader marks the verse that SOUNDS', () => {
  it('[Juan 3:16, Romanos 8:28] on Romanos 8:28: no row of Juan 3 is "being read"', async () => {
    const r = await openOn(RVR);
    await playList(
      r,
      [juan(16), {book: 'Romanos', chapter: 8, verse: 28, text: 'rvr 8:28'}],
      1,
    );
    expect(engineRef()).toBe('Romanos 8:28');
    speakFirstWord();
    await settle(r);
    expect(readRows(r)).toEqual([]);
    expect(karaokeRows(r)).toEqual([]);
    r.unmount();
  });

  it('[Juan 3:16, Romanos 8:28] on Juan 3:16: the row of 3:16, and its karaoke', async () => {
    const r = await openOn(RVR);
    await playList(
      r,
      [juan(16), {book: 'Romanos', chapter: 8, verse: 28, text: 'rvr 8:28'}],
      0,
    );
    expect(engineRef()).toBe('Juan 3:16');
    speakFirstWord();
    await settle(r);
    expect(readRows(r)).toEqual([16]);
    expect(karaokeRows(r)).toEqual([16]);
    r.unmount();
  });

  // The lookup is by EXACT number (revL3 #4): a reader whose version lacks
  // 3:20 marks no row while 3:20 sounds, not the next one (3:21).
  it('reader without 3:20, [Juan 3:20, Romanos 8:28] on 3:20: no row', async () => {
    mockMissing = 20;
    const r = await openOn(RVR);
    await playList(
      r,
      [juan(20), {book: 'Romanos', chapter: 8, verse: 28, text: 'rvr 8:28'}],
      0,
    );
    expect(engineRef()).toBe('Juan 3:20');
    speakFirstWord();
    await settle(r);
    expect(readRows(r)).toEqual([]);
    expect(karaokeRows(r)).toEqual([]);
    r.unmount();
  });

  // The spoken verse must be in this CHAPTER, not just this book (revL3 #5):
  // Juan 4:16 sounding is not the row of Juan 3:16.
  it('[Juan 3:16, Juan 4:16] on Juan 4:16: no row of Juan 3', async () => {
    const r = await openOn(RVR);
    await playList(
      r,
      [juan(16), {book: 'Juan', chapter: 4, verse: 16, text: 'rvr 4:16'}],
      1,
    );
    expect(engineRef()).toBe('Juan 4:16');
    speakFirstWord();
    await settle(r);
    expect(readRows(r)).toEqual([]);
    expect(karaokeRows(r)).toEqual([]);
    r.unmount();
  });

  it('[Juan 3:16, Juan 3:17] on the second: the row of 3:17', async () => {
    const r = await openOn(RVR);
    await playList(r, [juan(16), juan(17)], 1);
    expect(engineRef()).toBe('Juan 3:17');
    speakFirstWord();
    await settle(r);
    expect(readRows(r)).toEqual([17]);
    expect(karaokeRows(r)).toEqual([17]);
    r.unmount();
  });

  it('[Romanos 8:28, Juan 3:16] on Juan 3:16: the row of 3:16 (first verse elsewhere)', async () => {
    const r = await openOn(RVR);
    await playList(
      r,
      [{book: 'Romanos', chapter: 8, verse: 28, text: 'rvr 8:28'}, juan(16)],
      1,
    );
    expect(engineRef()).toBe('Juan 3:16');
    speakFirstWord();
    await settle(r);
    expect(readRows(r)).toEqual([16]);
    expect(karaokeRows(r)).toEqual([16]);
    r.unmount();
  });

  // A plan day of one reading is a list that IS this chapter whole.
  it('a list that is Juan 3 whole (a plan day) on 3:16: the row of 3:16', async () => {
    const r = await openOn(RVR);
    await playList(
      r,
      Array.from({length: 36}, (_, i) => juan(i + 1)),
      15,
    );
    speakFirstWord();
    await settle(r);
    expect(readRows(r)).toEqual([16]);
    expect(karaokeRows(r)).toEqual([16]);
    r.unmount();
  });

  // The chapter queue of this reader: unchanged (index = row).
  it('control: the chapter queue of Juan 3 on 3:16 marks the row of 3:16', async () => {
    const r = await openOn(RVR);
    fireEvent.press(r.getByText(t.verse.audio));
    await letItSpeak();
    act(() => engine!.goToVerse(15));
    await letItSpeak();
    await settle(r);
    expect(engine!.queueInfo.mode).toBe('chapter');
    expect(engineRef()).toBe('Juan 3:16');
    speakFirstWord();
    await settle(r);
    expect(readRows(r)).toEqual([16]);
    expect(karaokeRows(r)).toEqual([16]);
    r.unmount();
  });

  // The engine on another chapter (continuous playback): no row, as before.
  // The auto-scroll pins the spoken verse 140 px from the top.
  it('[Juan 3:16, Romanos 8:28]: the auto-scroll goes to 3:16, then stays on Romanos 8:28', async () => {
    const r = await openOn(RVR);
    layOutRows(r);
    scrollTo.mockClear();
    await playList(
      r,
      [juan(16), {book: 'Romanos', chapter: 8, verse: 28, text: 'rvr 8:28'}],
      0,
    );
    expect(scrollTo).toHaveBeenLastCalledWith({y: 1460, animated: true});
    scrollTo.mockClear();
    act(() => engine!.goToVerse(1));
    await letItSpeak();
    await settle(r);
    expect(engineRef()).toBe('Romanos 8:28');
    expect(scrollTo).not.toHaveBeenCalled();
    r.unmount();
  });

  // Focus mode lights the spoken verse (Sprint 81) and dims the rest.
  it('[Juan 3:16, Romanos 8:28] in Focus mode: 3:16 lit, then no audio spotlight on Romanos 8:28', async () => {
    const r = await openOn(RVR);
    fireEvent.press(r.getByLabelText(t.verse.focusMode));
    await settle(r);
    expect(litRows(r)).toEqual('all');
    await playList(
      r,
      [juan(16), {book: 'Romanos', chapter: 8, verse: 28, text: 'rvr 8:28'}],
      0,
    );
    expect(litRows(r)).toEqual([16]);
    act(() => engine!.goToVerse(1));
    await letItSpeak();
    await settle(r);
    expect(engineRef()).toBe('Romanos 8:28');
    expect(litRows(r)).toEqual('all');
    r.unmount();
  });

  it('control: the chapter queue of Juan 4 marks no row of Juan 3', async () => {
    const r = await openOn(RVR);
    act(() =>
      engine!.loadChapter(
        Array.from({length: 5}, (_, i) => ({
          book: 'Juan',
          chapter: 4,
          verse: i + 1,
          text: `rvr 4:${i + 1}`,
        })),
      ),
    );
    act(() => engine!.goToVerse(1));
    act(() => {
      engine!.play();
    });
    await letItSpeak();
    await settle(r);
    expect(engine!.queueInfo.mode).toBe('chapter');
    speakFirstWord();
    await settle(r);
    expect(readRows(r)).toEqual([]);
    expect(karaokeRows(r)).toEqual([]);
    r.unmount();
  });
});
